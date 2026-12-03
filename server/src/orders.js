import { randomUUID } from 'node:crypto';
import { CLOSED_STATUSES, ORDER_STATUSES, ORDER_TYPES, createClaim } from './schema.js';
import { audit } from './audit.js';
import { requirePermission } from './auth.js';
import { cleanName } from './op.js';

// Share of an order the insurer is expected to pay. A flat placeholder; in reality it depends on the
// payer, the HCPCS code and the plan.
const INSURANCE_SHARE = 0.8;

const now = () => new Date().toISOString();

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export function registerOrderRoutes(app, db, integration) {
  const payerFor = (patientId) =>
    db.prepare(
      `SELECT pay.NAME AS name FROM encounters e JOIN payers pay ON pay.Id = e.PAYER
       WHERE e.PATIENT = ? ORDER BY e.START DESC LIMIT 1`,
    ).get(patientId)?.name ?? 'NO_INSURANCE';

  const logEvent = (orderId, type, status, note, actor) =>
    db.prepare('INSERT INTO order_events (order_id, at, type, status, note, actor) VALUES (?, ?, ?, ?, ?, ?)')
      .run(orderId, now(), type, status ?? null, note ?? null, actor ?? null);

  /** An order of the user's clinic. Orders of other clinics are "not found". */
  function loadOrder(id, tenantId) {
    const o = db.prepare(
      `SELECT o.*, p.FIRST AS first, p.LAST AS last FROM orders o
       LEFT JOIN patients p ON p.Id = o.patient_id WHERE o.id = ? AND o.tenant_id = ?`,
    ).get(id, tenantId);
    if (!o) throw new HttpError(404, 'Order not found');
    const items = db.prepare(
      `SELECT oi.id, oi.item_no AS itemNo, c.name, c.hcpcs, c.category, c.tracking, c.kind, oi.qty, oi.unit_price AS unitPrice,
              ROUND(oi.qty * oi.unit_price, 2) AS lineTotal
       FROM order_items oi JOIN catalog_items c ON c.item_no = oi.item_no WHERE oi.order_id = ? ORDER BY oi.id`,
    ).all(id);
    const serials = db.prepare('SELECT serial_no FROM order_item_serials WHERE order_item_id = ? ORDER BY unit');
    for (const i of items) i.serials = serials.all(i.id).map((s) => s.serial_no);
    const payer = payerFor(o.patient_id);
    const share = payer === 'NO_INSURANCE' ? 0 : INSURANCE_SHARE;
    const total = +items.reduce((s, i) => s + i.lineTotal, 0).toFixed(2);
    return {
      ...summary(o),
      notes: o.notes,
      payer,
      items,
      financials: {
        total,
        insuranceEstimate: +(total * share).toFixed(2),
        patientEstimate: +(total * (1 - share)).toFixed(2),
        insuranceShare: share,
      },
      measurements: db.prepare(
        'SELECT id, name, value, unit, measured_at AS measuredAt FROM order_measurements WHERE order_id = ? ORDER BY id',
      ).all(id),
      events: db.prepare('SELECT id, at, type, status, note, actor FROM order_events WHERE order_id = ? ORDER BY id').all(id),
      erp: integration.forOrder(id),
    };
  }

  /** Checks the serial numbers sent with a delivery: { [orderItemId]: string[] }, one per unit, unique in the order. */
  function deliverySerials(order, body) {
    const result = new Map();
    const seen = new Set();
    for (const item of order.items.filter((i) => i.tracking === 'serial')) {
      const list = (Array.isArray(body[item.id]) ? body[item.id] : []).map((s) => String(s ?? '').trim());
      if (list.length !== item.qty || list.some((s) => !s)) {
        throw new HttpError(400, `${item.name} (${item.itemNo}) needs ${item.qty} serial number${item.qty > 1 ? 's' : ''}`);
      }
      for (const sn of list) {
        if (sn.length > 40 || !/^[A-Za-z0-9._/-]+$/.test(sn)) throw new HttpError(400, `Serial number "${sn}" is not valid`);
        const key = `${item.itemNo}|${sn.toUpperCase()}`;
        if (seen.has(key)) throw new HttpError(400, `Serial number ${sn} is entered twice`);
        seen.add(key);
      }
      result.set(item.id, list);
    }
    return result;
  }

  const summary = (o) => ({
    id: o.id,
    orderNo: o.order_no,
    patientId: o.patient_id,
    tenantId: o.tenant_id,
    patientName: `${cleanName(o.last)}, ${cleanName(o.first)}`,
    type: o.order_type,
    side: o.side,
    diagnosisCode: o.diagnosis_code,
    diagnosis: o.diagnosis,
    practitioner: o.practitioner,
    status: o.status,
    createdAt: o.created_at,
    updatedAt: o.updated_at,
  });

  const route = (handler) => (req, res) => {
    try {
      const result = handler(req, res);
      res.status(req.method === 'POST' ? 201 : 200).json(result);
    } catch (e) {
      if (!(e instanceof HttpError)) console.error(e);
      res.status(e.status ?? 500).json({ error: e.message });
    }
  };

  /** Audits an order request. The patient id comes from the order, so it is looked up first. */
  const auditOrder = (req, res, next) => {
    const o = db.prepare('SELECT patient_id FROM orders WHERE id = ? AND tenant_id = ?').get(req.params.id, req.user.tenantId);
    audit(res, { resourceType: 'Order', resourceId: req.params.id, patientId: o?.patient_id });
    next();
  };

  // The BC item list. ?prescribe=1 (the prescription form) adds the billing codes (kind 'hcpcs'), codes first;
  // without it only goods (UC-05 purchasing orders goods from vendors, never codes).
  app.get('/api/catalog', requirePermission('orders.read'), route((req) => {
    const type = req.query.type?.toString();
    const prescribe = req.query.prescribe === '1';
    const where = [type && 'order_type = ?', !prescribe && "kind = 'item'"].filter(Boolean);
    return db.prepare(
      `SELECT item_no AS itemNo, name, category, order_type AS type, hcpcs, unit_price AS unitPrice, inventory, tracking,
              vendor, vendor_phone AS vendorPhone, manufacturer, unit_cost AS unitCost, kind
       FROM catalog_items ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY kind = 'item', item_no`,
    ).all(...(type ? [type] : []));
  }));

  app.get('/api/orders', requirePermission('orders.read'), route((req, res) => {
    audit(res, { resourceType: 'Order', action: 'search' });
    const open = req.query.open === 'true';
    const rows = db.prepare(
      `SELECT o.*, p.FIRST AS first, p.LAST AS last FROM orders o LEFT JOIN patients p ON p.Id = o.patient_id
       WHERE o.tenant_id = ? ${open ? `AND o.status NOT IN (${CLOSED_STATUSES.map(() => '?').join(',')})` : ''}
       ORDER BY o.updated_at DESC`,
    ).all(req.user.tenantId, ...(open ? CLOSED_STATUSES : []));
    return rows.map(summary);
  }));

  // The patient has already been checked against the user's clinic (server.js).
  app.get('/api/patients/:id/orders', requirePermission('orders.read'), route((req) =>
    db.prepare(
      `SELECT o.*, p.FIRST AS first, p.LAST AS last FROM orders o LEFT JOIN patients p ON p.Id = o.patient_id
       WHERE o.patient_id = ? AND o.tenant_id = ? ORDER BY o.created_at DESC`,
    ).all(req.params.id, req.user.tenantId).map(summary)));

  app.post('/api/patients/:id/orders', requirePermission('orders.write'), route((req, res) => {
    const { type, side, diagnosisCode, diagnosis, practitioner, notes, items = [] } = req.body ?? {};
    if (!ORDER_TYPES.includes(type)) throw new HttpError(400, `type must be one of ${ORDER_TYPES.join(', ')}`);
    if (!items.length) throw new HttpError(400, 'An order needs at least one item');

    const price = db.prepare('SELECT unit_price, order_type FROM catalog_items WHERE item_no = ?');
    const lines = items.map(({ itemNo, qty = 1 }) => {
      const item = price.get(itemNo);
      if (!item) throw new HttpError(400, `Unknown item ${itemNo}`);
      if (item.order_type !== type) throw new HttpError(400, `Item ${itemNo} is not a ${type} item`);
      if (!Number.isInteger(qty) || qty < 1) throw new HttpError(400, `Invalid quantity for ${itemNo}`);
      return { itemNo, qty, unitPrice: item.unit_price };
    });

    const id = randomUUID();
    audit(res, { resourceType: 'Order', action: 'create', resourceId: id });
    const n = db.prepare('SELECT COUNT(*) AS n FROM orders').get().n + 1;
    const orderNo = `ORD-${String(n).padStart(5, '0')}`;
    const ts = now();
    db.exec('BEGIN');
    try {
      db.prepare(
        `INSERT INTO orders (id, order_no, tenant_id, patient_id, order_type, side, diagnosis_code, diagnosis, practitioner, notes, status, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(id, orderNo, req.user.tenantId, req.params.id, type, side ?? null, diagnosisCode ?? null, diagnosis ?? null,
        practitioner || req.user.name, notes ?? null, ORDER_STATUSES[0], ts, ts);
      const insertItem = db.prepare('INSERT INTO order_items (order_id, item_no, qty, unit_price) VALUES (?, ?, ?, ?)');
      for (const l of lines) insertItem.run(id, l.itemNo, l.qty, l.unitPrice);
      logEvent(id, 'created', ORDER_STATUSES[0], `${lines.length} item(s)`, req.user.email);
      integration.orderCreated({ id, orderNo, patientId: req.params.id, type, tenantId: req.user.tenantId });
      db.exec('COMMIT');
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }
    return loadOrder(id, req.user.tenantId);
  }));

  // Prescription Summary (Nymbl mock-up): every case (prescription) of the clinic with what the work list needs:
  // patient no., description, branch, status and days in it, who created it, the total, and the BC job's state.
  app.get('/api/prescriptions', requirePermission('orders.read'), route((req, res) => {
    audit(res, { resourceType: 'Order', action: 'search', resourceId: 'prescription-summary' });
    const rows = db.prepare(
      `SELECT o.*, p.FIRST AS first, p.LAST AS last, d.patient_no,
              (SELECT actor FROM order_events e WHERE e.order_id = o.id AND e.type = 'created' ORDER BY e.id LIMIT 1) AS created_by,
              (SELECT MAX(at) FROM order_events e WHERE e.order_id = o.id AND e.type IN ('created', 'status')) AS status_since,
              (SELECT MAX(at) FROM order_events e WHERE e.order_id = o.id) AS last_activity,
              (SELECT ROUND(SUM(oi.qty * oi.unit_price), 2) FROM order_items oi WHERE oi.order_id = o.id) AS total,
              (SELECT c.name FROM order_items oi JOIN catalog_items c ON c.item_no = oi.item_no WHERE oi.order_id = o.id ORDER BY oi.id LIMIT 1) AS first_item,
              (SELECT COUNT(*) FROM order_items oi WHERE oi.order_id = o.id) AS item_count,
              (SELECT bc_no FROM bc_links l WHERE l.entity = 'order' AND l.local_id = o.id) AS job_no,
              (SELECT COUNT(*) FROM integration_outbox m WHERE m.order_id = o.id AND m.status = 'failed') AS bc_failed,
              (SELECT COUNT(*) FROM integration_outbox m WHERE m.order_id = o.id AND m.status = 'pending') AS bc_pending,
              (SELECT COUNT(*) FROM integration_outbox m WHERE m.order_id = o.id) AS bc_messages,
              EXISTS (SELECT 1 FROM order_events e WHERE e.order_id = o.id AND e.type = 'erp' AND e.note LIKE '%invoiced in Business Central%') AS bc_invoiced,
              (SELECT MIN(a.start) FROM appointments a WHERE a.order_id = o.id AND a.type = 'Delivery'
                 AND a.status NOT IN ('cancelled', 'no_show')) AS delivery_at
       FROM orders o
       LEFT JOIN patients p ON p.Id = o.patient_id
       LEFT JOIN patient_details d ON d.patient_id = o.patient_id
       WHERE o.tenant_id = ? ORDER BY o.created_at DESC`,
    ).all(req.user.tenantId);
    const day = 24 * 3600 * 1000;
    return rows.map((r) => ({
      ...summary(r),
      patientNo: r.patient_no ?? null,
      description: [r.first_item, r.item_count > 1 ? `+${r.item_count - 1} more` : null, r.side].filter(Boolean).join(' · '),
      branch: req.user.tenantName,
      statusSince: r.status_since,
      daysInStatus: r.status_since ? Math.floor((Date.now() - Date.parse(r.status_since)) / day) : null,
      lastActivity: r.last_activity,
      createdBy: r.created_by,
      deliveryAt: r.delivery_at ?? null,
      total: r.total ?? 0,
      bc: {
        jobNo: r.job_no,
        state: r.bc_failed ? 'failed' : r.bc_pending ? 'pending' : r.bc_invoiced ? 'invoiced' : r.job_no ? 'open' : r.bc_messages ? 'pending' : 'none',
      },
    }));
  }));

  app.get('/api/orders/:id', auditOrder, requirePermission('orders.read'), route((req) => loadOrder(req.params.id, req.user.tenantId)));

  app.post('/api/orders/:id/status', auditOrder, requirePermission('orders.write'), route((req) => {
    const order = loadOrder(req.params.id, req.user.tenantId);
    const { status, note } = req.body ?? {};
    if (CLOSED_STATUSES.includes(order.status)) throw new HttpError(409, `Order is already ${order.status}`);
    const next = ORDER_STATUSES[ORDER_STATUSES.indexOf(order.status) + 1];
    if (status !== next && status !== 'cancelled') {
      throw new HttpError(409, `From ${order.status} the order can move to ${next} or cancelled`);
    }
    // UC-04 Deliver device: every unit of a serial-tracked item needs the serial number the CPO reads off the device.
    const serialsByItem = status === 'delivered' ? deliverySerials(order, req.body?.serials ?? {}) : new Map();
    db.exec('BEGIN');
    try {
      db.prepare('UPDATE orders SET status = ?, updated_at = ? WHERE id = ?').run(status, now(), order.id);
      const addSerial = db.prepare(
        'INSERT OR REPLACE INTO order_item_serials (order_item_id, unit, serial_no, recorded_at, recorded_by) VALUES (?, ?, ?, ?, ?)',
      );
      for (const [itemId, list] of serialsByItem) list.forEach((sn, i) => addSerial.run(itemId, i + 1, sn, now(), req.user.email));
      logEvent(order.id, 'status', status, note, req.user.email);
      if (status === 'delivered') {
        integration.orderDelivered(loadOrder(order.id, req.user.tenantId));
        // Billing → Claims: the delivered prescription becomes a claim to the payer, in the same transaction.
        createClaim(db, { orderId: order.id, tenantId: req.user.tenantId, patientId: order.patientId, at: now(), user: req.user.email });
      }
      db.exec('COMMIT');
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }
    return loadOrder(order.id, req.user.tenantId);
  }));

  app.post('/api/orders/:id/measurements', auditOrder, requirePermission('orders.write'), route((req) => {
    const order = loadOrder(req.params.id, req.user.tenantId);
    const { name, value, unit } = req.body ?? {};
    if (!name?.trim() || value === undefined || value === '') throw new HttpError(400, 'name and value are required');
    db.prepare('INSERT INTO order_measurements (order_id, name, value, unit, measured_at) VALUES (?, ?, ?, ?, ?)')
      .run(order.id, name.trim(), String(value), unit ?? null, now());
    db.prepare('UPDATE orders SET updated_at = ? WHERE id = ?').run(now(), order.id);
    logEvent(order.id, 'measurement', null, `${name.trim()}: ${value}${unit ? ` ${unit}` : ''}`, req.user.email);
    return loadOrder(order.id, req.user.tenantId);
  }));
}
