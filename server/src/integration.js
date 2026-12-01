// Integration with Business Central through the API gateway, following the Clinics Template C4 model:
// "Nymbl sends job (patient case), item usage, reimbursement, co-payment and payment updates to Business Central"
// and "creates customers and retrieves items, stock, barcodes and prices".
//
// Outbox pattern: order changes and the BC messages they cause are written in the same database
// transaction (see orders.js). A dispatcher sends pending messages in order, per order, and retries
// transient failures with exponential backoff. Every message carries an externalId so a retry after
// a lost response does not create a duplicate in BC.
//
// Data residency (phase 4): every region fetches the item list, but only regions whose policy allows it
// (shared/regions.json, erpPatientData) send patient cases to Business Central. Elsewhere orders stay in the region.

import { requirePermission } from './auth.js';
import { REGION, REGION_ID } from './region.js';
import { cleanName } from './op.js';

const GATEWAY_URL = process.env.GATEWAY_URL ?? 'http://localhost:4200';
const GATEWAY_KEY = process.env.GATEWAY_KEY ?? 'emr-dev-key';
// Where BC should send webhooks: back through the gateway, which routes /emr/<region>/* to this API.
const WEBHOOK_URL = `${GATEWAY_URL}/emr/${REGION_ID}/webhooks/bc`;
const SENDS_PATIENT_DATA = REGION.erpPatientData;
const MAX_ATTEMPTS = 8;
const DISPATCH_MS = 1000;
const CATALOG_SYNC_MS = 5 * 60_000;

const now = () => new Date().toISOString();
const backoffSeconds = (attempts) => Math.min(60, 2 ** attempts);

// The Business Central API each message kind calls (names from the C4 model).
const BC_API = {
  'customer.create': 'Create Customer', 'job.create': 'Create Job', 'job.itemUsage': 'Post Item To Job',
  'job.reimbursement': 'Job Reimbursement', 'job.coPayment': 'Co-Payment Invoice', 'job.complete': 'Complete Job',
};

// How emblaEMR identifies itself to BC's Mapping Setup (Source Type).
const SOURCE_TYPE = 'EMBLAEMR';

class BcError extends Error {
  constructor(status, message, retryable, code) {
    super(message);
    this.status = status;
    this.retryable = retryable;
    this.code = code;
  }
}

/** Calls Business Central through the gateway. Network errors, timeouts, 429 and 5xx are retryable; other 4xx are not. */
async function bc(method, path, body) {
  let res;
  try {
    res = await fetch(`${GATEWAY_URL}/bc${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', 'Ocp-Apim-Subscription-Key': GATEWAY_KEY },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(8000),
    });
  } catch (e) {
    const reason = e.name === 'TimeoutError' ? 'timed out' : `unreachable (${e.cause?.code ?? e.message})`;
    throw new BcError(null, `Gateway ${reason}`, true);
  }
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    // Fixed by a person in BC, so the message waits and tries again: a missing Mapping Setup (Finance, UC-03) or
    // missing stock at the clinic's location (Procurement receives it, UC-04).
    const retryable = res.status >= 500 || res.status === 408 || res.status === 429
      || data?.code === 'MAPPING_MISSING' || data?.code === 'INSUFFICIENT_STOCK';
    throw new BcError(res.status, `${res.status}: ${data?.error ?? res.statusText}`, retryable, data?.code);
  }
  return data;
}

export function createIntegration(db) {
  const state = { catalogSyncedAt: null, catalogError: null, subscriptionId: null, webhooks: [] };

  const linkOf = (entity, localId) =>
    db.prepare('SELECT bc_no FROM bc_links WHERE entity = ? AND local_id = ?').get(entity, localId)?.bc_no ?? null;
  const link = (entity, localId, bcNo) =>
    db.prepare('INSERT OR REPLACE INTO bc_links (entity, local_id, bc_no, linked_at) VALUES (?, ?, ?, ?)')
      .run(entity, localId, bcNo, now());
  const logOrderEvent = (orderId, note) =>
    db.prepare("INSERT INTO order_events (order_id, at, type, note) VALUES (?, ?, 'erp', ?)").run(orderId, now(), note);

  function enqueue(orderId, kind, payload) {
    const ts = now();
    db.prepare(
      `INSERT INTO integration_outbox (order_id, kind, payload, status, attempts, next_attempt_at, created_at)
       VALUES (?, ?, ?, 'pending', 0, ?, ?)`,
    ).run(orderId, kind, JSON.stringify(payload), ts, ts);
  }

  // ---- What each order change sends. Called by orders.js inside its transaction. ----

  /**
   * UC-03 Create patient case: new order → BC customer (once per patient) and a BC job for the patient case.
   * Design: dev/embla/design-dsl/usecases/docs/04-uc03-create-patient-case.md.
   */
  function orderCreated(order) {
    if (!SENDS_PATIENT_DATA) {
      logOrderEvent(order.id, `Not sent to Business Central: ${REGION.policy}`);
      return;
    }
    // A customer is created once per patient: skip if BC already has one, or one is already waiting in the outbox.
    const customerQueued = db.prepare(
      "SELECT 1 FROM integration_outbox WHERE kind = 'customer.create' AND json_extract(payload, '$.externalId') = ? AND status != 'failed'",
    ).get(order.patientId);
    if (!linkOf('patient', order.patientId) && !customerQueued) {
      const p = db.prepare(
        `SELECT p.FIRST, p.LAST, p.ADDRESS, p.CITY, p.STATE, p.ZIP, d.address2, d.country
         FROM patients p LEFT JOIN patient_details d ON d.patient_id = p.Id WHERE p.Id = ?`,
      ).get(order.patientId);
      // Only what an invoice needs: name and billing address (ADR-0003). No date of birth, SSN, phone, email,
      // diagnosis or other clinical data goes to the ERP.
      enqueue(order.id, 'customer.create', {
        externalId: order.patientId,
        name: `${cleanName(p.FIRST)} ${cleanName(p.LAST)}`,
        address: [[p.ADDRESS, p.address2].filter(Boolean).join(', '), p.CITY, `${p.STATE} ${p.ZIP}`.trim(), p.country]
          .filter(Boolean).join(', '),
      });
    }
    // Link fields: the EMR's patient ID, case number and clinic, so BC and the EMR can find each other's records.
    enqueue(order.id, 'job.create', {
      externalId: order.id,
      patientId: order.patientId,
      caseNo: order.orderNo,
      clinic: order.tenantId,
      description: `${order.orderNo} · ${order.type}`,
    });
  }

  /**
   * UC-04 Deliver device: delivered order → item usage per unit (with the serial numbers the CPO recorded),
   * reimbursement and co-payment, then complete the job. Design: dev/embla/design-dsl/usecases/docs/05-uc04-deliver-device.md.
   */
  function orderDelivered(order) {
    if (!SENDS_PATIENT_DATA) return;
    // Orders from before the integration existed have no job yet.
    if (!db.prepare("SELECT 1 FROM integration_outbox WHERE order_id = ? AND kind = 'job.create'").get(order.id)) {
      orderCreated(order);
    }
    for (const item of order.items) {
      if (item.tracking !== 'serial') {
        enqueue(order.id, 'job.itemUsage', { externalId: `${order.id}:item:${item.id}`, itemNo: item.itemNo, quantity: item.qty });
        continue;
      }
      // Serial-tracked items are posted one unit per line.
      for (let unit = 1; unit <= item.qty; unit++) {
        enqueue(order.id, 'job.itemUsage', {
          externalId: `${order.id}:item:${item.id}:${unit}`,
          itemNo: item.itemNo,
          quantity: 1,
          // The serial number the CPO recorded at delivery (orders.js requires one per unit).
          serialNo: item.serials?.[unit - 1] ?? `SN-${order.orderNo}-${item.id}-${unit}`,
        });
      }
    }
    const { insuranceEstimate, patientEstimate } = order.financials;
    if (insuranceEstimate > 0) {
      enqueue(order.id, 'job.reimbursement', { externalId: `${order.id}:reimbursement`, billTo: order.payer, amount: insuranceEstimate });
    }
    if (patientEstimate > 0) {
      enqueue(order.id, 'job.coPayment', { externalId: `${order.id}:co-payment`, amount: patientEstimate });
    }
    enqueue(order.id, 'job.complete', {});
  }

  // ---- Sending ----

  const jobNoFor = (orderId) => {
    const no = linkOf('order', orderId);
    if (!no) throw new BcError(null, 'No BC job for this order yet', true);
    return no;
  };

  const SEND = {
    'customer.create': async (_orderId, p) => {
      const c = await bc('POST', '/cliniccommercial/customers', p);
      link('patient', p.externalId, c.no);
      return `Customer ${c.no}`;
    },
    'job.create': async (orderId, p) => {
      const customerNo = linkOf('patient', p.patientId);
      if (!customerNo) throw new BcError(null, 'Patient has no BC customer yet', true);
      // Messages queued before UC-03 have no case number or clinic; they still create a job, without the links.
      const j = await bc('POST', '/job/jobs', {
        externalId: p.externalId, customerNo, description: p.description,
        ...(p.clinic && { sourceType: SOURCE_TYPE, externalPatientId: p.patientId, externalCaseNo: p.caseNo, externalClinicCode: p.clinic }),
      });
      link('order', orderId, j.no);
      logOrderEvent(orderId, `Job ${j.no} created in Business Central for customer ${customerNo}${j.locationCode ? `, location ${j.locationCode}` : ''}`);
      return `Job ${j.no}`;
    },
    'job.itemUsage': async (orderId, p) => {
      const e = await bc('POST', `/job/jobs/${jobNoFor(orderId)}/itemUsage`, p);
      return `Ledger entry ${e.id}`;
    },
    'job.reimbursement': async (orderId, p) => {
      const l = await bc('POST', `/job/jobs/${jobNoFor(orderId)}/reimbursement`, p);
      return `Planning line ${l.id}`;
    },
    'job.coPayment': async (orderId, p) => {
      const l = await bc('POST', `/job/jobs/${jobNoFor(orderId)}/coPaymentInvoice`, p);
      return `Invoice ${l.invoice_no}`;
    },
    'job.complete': async (orderId) => {
      const j = await bc('POST', `/job/jobs/${jobNoFor(orderId)}/complete`, {});
      logOrderEvent(orderId, `Delivery posted to job ${j.no}; job is ${j.status}`);
      return `Job ${j.no} ${j.status}`;
    },
  };

  // A message waits for every earlier message of the same order, so BC sees them in order
  // (no item usage before the job exists). A failed message therefore blocks the rest of its order.
  const due = db.prepare(
    `SELECT m.* FROM integration_outbox m
     WHERE m.status = 'pending' AND m.next_attempt_at <= ?
       AND NOT EXISTS (SELECT 1 FROM integration_outbox e WHERE e.order_id = m.order_id AND e.id < m.id AND e.status != 'sent')
     ORDER BY m.id LIMIT 20`,
  );
  const headOf = db.prepare("SELECT * FROM integration_outbox WHERE order_id = ? AND status != 'sent' ORDER BY id LIMIT 1");

  /** Sends one message. Returns false if it failed, which stops the rest of its order for now. */
  async function send(m) {
    const attempts = m.attempts + 1;
    try {
      const result = await SEND[m.kind](m.order_id, JSON.parse(m.payload));
      db.prepare(
        "UPDATE integration_outbox SET status = 'sent', attempts = ?, result = ?, last_error = NULL, sent_at = ? WHERE id = ?",
      ).run(attempts, result, now(), m.id);
      return true;
    } catch (e) {
      const giveUp = !e.retryable || attempts >= MAX_ATTEMPTS;
      const next = new Date(Date.now() + backoffSeconds(attempts) * 1000).toISOString();
      db.prepare('UPDATE integration_outbox SET status = ?, attempts = ?, last_error = ?, next_attempt_at = ? WHERE id = ?')
        .run(giveUp ? 'failed' : 'pending', attempts, e.message, next, m.id);
      if (giveUp) logOrderEvent(m.order_id, `${BC_API[m.kind]} failed and needs attention: ${e.message}`);
      if (!(e instanceof BcError)) console.error(e);
      return false;
    }
  }

  /** Orders are independent of each other, so they are sent in parallel; within an order, one at a time. */
  async function dispatch() {
    const orders = due.all(now()).map((m) => m.order_id);
    await Promise.all(orders.map(async (orderId) => {
      for (;;) {
        const m = headOf.get(orderId);
        if (!m || m.status !== 'pending' || m.next_attempt_at > now() || !(await send(m))) return;
      }
    }));
  }

  // ---- Catalogue (Get Items) and webhook subscription ----

  async function syncCatalog() {
    try {
      const items = await bc('GET', '/cliniccommercial/items');
      const upsert = db.prepare(
        `INSERT INTO catalog_items (item_no, name, category, order_type, hcpcs, unit_price, inventory, tracking, vendor, vendor_phone, manufacturer, unit_cost)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (item_no) DO UPDATE SET name = excluded.name, category = excluded.category, order_type = excluded.order_type,
           hcpcs = excluded.hcpcs, unit_price = excluded.unit_price, inventory = excluded.inventory, tracking = excluded.tracking,
           vendor = excluded.vendor, vendor_phone = excluded.vendor_phone, manufacturer = excluded.manufacturer, unit_cost = excluded.unit_cost`,
      );
      for (const i of items) {
        upsert.run(i.no, i.description, i.itemCategory, i.orderType, i.hcpcs, i.unitPrice, i.inventory, i.tracking,
          i.vendor ?? null, i.vendorPhone ?? null, i.manufacturer ?? null, i.unitCost ?? null);
      }
      state.catalogSyncedAt = now();
      state.catalogError = null;
      return items.length;
    } catch (e) {
      state.catalogError = e.message;
      throw e;
    }
  }

  async function subscribe() {
    const sub = await bc('POST', '/subscriptions', { notificationUrl: WEBHOOK_URL, resource: 'jobs' });
    state.subscriptionId = sub.id;
  }

  async function bootstrap() {
    try {
      if (!state.catalogSyncedAt) await syncCatalog();
      if (SENDS_PATIENT_DATA && !state.subscriptionId) await subscribe();
      console.log(`Integration: catalogue synced${SENDS_PATIENT_DATA ? ' and BC webhook subscribed' : ''}`);
    } catch (e) {
      console.log(`Integration: Business Central not reachable yet (${e.message}); retrying in 10s`);
      setTimeout(bootstrap, 10_000);
    }
  }

  // ---- UC-05 Purchase orders: Order Item Request out, Order Status back ----

  /** Sends purchase orders that are waiting, one request per PO, all lines in it. Retries like the outbox. */
  async function sendPurchaseOrders() {
    const due = db.prepare(
      "SELECT * FROM purchase_orders WHERE bc_status = 'pending' AND (bc_next_at IS NULL OR bc_next_at <= ?) ORDER BY created_at LIMIT 10",
    ).all(now());
    for (const po of due) {
      const lines = db.prepare('SELECT * FROM purchase_order_lines WHERE po_id = ? ORDER BY line_no').all(po.id);
      const attempts = po.bc_attempts + 1;
      try {
        const status = await bc('POST', '/purchase/orderItemRequests', {
          externalId: po.id, sourceType: SOURCE_TYPE, externalClinicCode: po.tenant_id, reference: po.po_no,
          lines: lines.map((l) => ({
            externalId: `${po.id}:${l.id}`, itemNo: l.item_no, quantity: l.qty,
            unitCost: Math.round((l.pur_price - l.discount) * 100) / 100,
            // A patient-specific line is linked to the patient's job, where the region allows patient data in BC.
            jobNo: SENDS_PATIENT_DATA && l.order_id ? linkOf('order', l.order_id) : null,
          })),
        });
        db.prepare("UPDATE purchase_orders SET bc_status = 'sent', bc_attempts = ?, bc_error = NULL WHERE id = ?").run(attempts, po.id);
        applyPurchaseStatus(po.id, status);
      } catch (e) {
        const giveUp = !e.retryable || attempts >= MAX_ATTEMPTS;
        db.prepare('UPDATE purchase_orders SET bc_status = ?, bc_attempts = ?, bc_error = ?, bc_next_at = ? WHERE id = ?')
          .run(giveUp ? 'failed' : 'pending', attempts, e.message, new Date(Date.now() + backoffSeconds(attempts) * 1000).toISOString(), po.id);
        if (!(e instanceof BcError)) console.error(e);
      }
    }
  }

  /** Writes BC's Order Status onto the PO and its lines. */
  function applyPurchaseStatus(poId, status) {
    db.prepare('UPDATE purchase_orders SET bc_state = ?, bc_synced_at = ? WHERE id = ?').run(status.status, now(), poId);
    const setLine = db.prepare('UPDATE purchase_order_lines SET bc_status = ?, bc_po_no = ?, bc_reason = ? WHERE id = ? AND po_id = ?');
    for (const l of status.lines ?? []) setLine.run(l.status, l.poNo ?? null, l.reason ?? null, Number(l.externalId.split(':').pop()), poId);
  }

  /** Order Status: re-reads POs that BC hasn't finished (approval, receipt), at most every 5 seconds each. */
  async function pollPurchaseOrders() {
    const open = db.prepare(
      `SELECT id FROM purchase_orders WHERE bc_status = 'sent' AND COALESCE(bc_state, '') NOT IN ('Received', 'Rejected')
       AND (bc_synced_at IS NULL OR bc_synced_at <= ?) ORDER BY bc_synced_at LIMIT 10`,
    ).all(new Date(Date.now() - 5000).toISOString());
    for (const po of open) {
      try {
        applyPurchaseStatus(po.id, await bc('GET', `/purchase/orderItemRequests/${encodeURIComponent(po.id)}`));
      } catch (e) {
        if (!(e instanceof BcError)) console.error(e);
      }
    }
  }

  function start() {
    bootstrap();
    const loop = () => dispatch().catch(console.error).finally(() => setTimeout(loop, DISPATCH_MS));
    loop();
    const purchasing = () => sendPurchaseOrders().then(pollPurchaseOrders).catch(console.error).finally(() => setTimeout(purchasing, 2000));
    purchasing();
    setInterval(() => syncCatalog().catch(() => {}), CATALOG_SYNC_MS);
  }

  // ---- Read side for the UI ----

  const messageJson = (m) => ({
    id: m.id, orderId: m.order_id, orderNo: m.order_no, kind: m.kind, payload: JSON.parse(m.payload),
    status: m.status, attempts: m.attempts, nextAttemptAt: m.status === 'pending' ? m.next_attempt_at : null,
    lastError: m.last_error, result: m.result, createdAt: m.created_at, sentAt: m.sent_at,
  });

  function forOrder(orderId) {
    return {
      jobNo: linkOf('order', orderId),
      messages: db.prepare(
        `SELECT m.*, o.order_no FROM integration_outbox m JOIN orders o ON o.id = m.order_id WHERE m.order_id = ? ORDER BY m.id`,
      ).all(orderId).map(messageJson),
    };
  }

  /** BC's webhook, delivered through the gateway. Registered before authentication: there is no user. */
  function registerWebhook(app) {
    // The gateway has already checked BC's subscription key and tells us who the caller is.
    app.post('/api/webhooks/bc', (req, res) => {
      if (req.get('x-consumer') !== 'Business Central') return res.status(401).json({ error: 'Webhooks must come through the gateway' });
      const event = req.body ?? {};
      state.webhooks = [{ ...event, receivedAt: now() }, ...state.webhooks].slice(0, 20);
      if (event.changeType === 'invoiced' && db.prepare('SELECT 1 FROM orders WHERE id = ?').get(event.externalId ?? '')) {
        const list = (event.invoices ?? []).map((i) => `${i.no} to ${i.billTo} ${i.amount}`).join('; ');
        logOrderEvent(event.externalId, `Job ${event.jobNo} invoiced in Business Central: ${list}`);
      }
      res.json({ received: true });
    });
  }

  function registerRoutes(app) {
    const route = (handler) => async (req, res) => {
      try {
        res.json(await handler(req));
      } catch (e) {
        // Expected answers (404, 409) are not crashes; only unexpected errors are logged.
        if (!(e instanceof BcError) && !(e.status < 500)) console.error(e);
        res.status(e instanceof BcError ? (e.status === 404 ? 404 : 502) : e.status ?? 500).json({ error: e.message });
      }
    };
    const optional = (p) => p.then((v) => v, (e) => ({ error: e.message }));

    const read = requirePermission('integration.read');
    const manage = requirePermission('integration.manage');

    app.get('/api/integration/status', read, route(async (req) => {
      const [gateway, bcHealth, chaos] = await Promise.all([
        optional(fetch(`${GATEWAY_URL}/gateway/health`, { signal: AbortSignal.timeout(2000) }).then((r) => r.json())),
        optional(bc('GET', '/health')),
        optional(bc('GET', '/admin/chaos')),
      ]);
      const counts = Object.fromEntries(
        db.prepare(
          'SELECT m.status, COUNT(*) AS n FROM integration_outbox m JOIN orders o ON o.id = m.order_id WHERE o.tenant_id = ? GROUP BY m.status',
        ).all(req.user.tenantId).map((r) => [r.status, r.n]),
      );
      return {
        gateway: { url: GATEWAY_URL, ok: !gateway.error, error: gateway.error ?? null },
        bc: { ok: !bcHealth.error, error: bcHealth.error ?? null, failureRate: chaos.failureRate ?? null },
        catalog: { syncedAt: state.catalogSyncedAt, error: state.catalogError,
          items: db.prepare('SELECT COUNT(*) AS n FROM catalog_items').get().n },
        subscription: { id: state.subscriptionId, url: SENDS_PATIENT_DATA ? WEBHOOK_URL : null },
        residency: { region: REGION_ID, regionName: REGION.name, sendsPatientData: SENDS_PATIENT_DATA, policy: REGION.policy },
        outbox: { pending: counts.pending ?? 0, failed: counts.failed ?? 0, sent: counts.sent ?? 0 },
        webhooks: state.webhooks,
      };
    }));

    app.get('/api/integration/outbox', read, route((req) => {
      const status = req.query.status?.toString();
      return db.prepare(
        `SELECT m.*, o.order_no FROM integration_outbox m JOIN orders o ON o.id = m.order_id
         WHERE o.tenant_id = ? ${status ? 'AND m.status = ?' : ''} ORDER BY m.id DESC LIMIT 200`,
      ).all(req.user.tenantId, ...(status ? [status] : [])).map(messageJson);
    }));

    app.post('/api/integration/outbox/:id/retry', manage, route((req) => {
      const r = db.prepare(
        `UPDATE integration_outbox SET status = 'pending', attempts = 0, next_attempt_at = ?
         WHERE id = ? AND status = 'failed' AND order_id IN (SELECT id FROM orders WHERE tenant_id = ?)`,
      ).run(now(), req.params.id, req.user.tenantId);
      if (!r.changes) throw Object.assign(new Error('Only failed messages can be retried'), { status: 409 });
      return { retried: Number(req.params.id) };
    }));

    app.post('/api/integration/catalog/sync', manage, route(async () => ({ items: await syncCatalog(), syncedAt: state.catalogSyncedAt })));
    app.get('/api/integration/bc/api-log', read, route(() => bc('GET', '/admin/apiLog?limit=50')));
    app.post('/api/integration/bc/chaos', manage, route((req) => bc('POST', '/admin/chaos', { failureRate: req.body?.failureRate })));

    // JobStatus (UC-03): the BC job for one of this clinic's orders, looked up by the order id (BC's externalId).
    app.get('/api/integration/bc/jobStatus/:orderId', requirePermission('orders.read', 'integration.read'), route((req) => {
      if (!db.prepare('SELECT 1 FROM orders WHERE id = ? AND tenant_id = ?').get(req.params.orderId, req.user.tenantId)) {
        throw Object.assign(new Error('Order not found'), { status: 404 });
      }
      return bc('GET', `/job/jobStatus?externalId=${encodeURIComponent(req.params.orderId)}`);
    }));

    // GetPurchaseStatuses (UC-07): the purchase lines BC holds for one of this clinic's jobs, whether requested on BC's
    // Purchase Request page or sent as a UC-05 order item request.
    app.get('/api/integration/bc/purchaseStatuses', requirePermission('orders.read', 'integration.read'), route((req) => {
      const jobNo = String(req.query.jobNo ?? '');
      const link = db.prepare(
        "SELECT 1 FROM bc_links l JOIN orders o ON o.id = l.local_id WHERE l.entity = 'order' AND l.bc_no = ? AND o.tenant_id = ?",
      ).get(jobNo, req.user.tenantId);
      if (!link) throw Object.assign(new Error('Job not found'), { status: 404 });
      return bc('GET', `/purchase/purchaseStatuses?jobNo=${encodeURIComponent(jobNo)}`);
    }));

    // GetItemJobs (UC-08): every item posted to one of this clinic's jobs, ordered or scanned in BC.
    app.get('/api/integration/bc/itemJobs', requirePermission('orders.read', 'integration.read'), route((req) => {
      const jobNo = String(req.query.jobNo ?? '');
      const link = db.prepare(
        "SELECT 1 FROM bc_links l JOIN orders o ON o.id = l.local_id WHERE l.entity = 'order' AND l.bc_no = ? AND o.tenant_id = ?",
      ).get(jobNo, req.user.tenantId);
      if (!link) throw Object.assign(new Error('Job not found'), { status: 404 });
      return bc('GET', `/job/itemJobs?jobNo=${encodeURIComponent(jobNo)}`);
    }));

    // The BC job behind one of this clinic's orders.
    app.get('/api/integration/bc/jobs/:no', requirePermission('orders.read', 'integration.read'), route((req) => {
      const link = db.prepare(
        "SELECT o.id FROM bc_links l JOIN orders o ON o.id = l.local_id WHERE l.entity = 'order' AND l.bc_no = ? AND o.tenant_id = ?",
      ).get(req.params.no, req.user.tenantId);
      if (!link) throw Object.assign(new Error('Job not found'), { status: 404 });
      return bc('GET', `/job/jobs/${encodeURIComponent(req.params.no)}`);
    }));
  }

  return { orderCreated, orderDelivered, forOrder, registerRoutes, registerWebhook, start };
}
