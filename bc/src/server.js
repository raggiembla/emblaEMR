// A simulated Microsoft Dynamics 365 Business Central: the slice of the Clinics Template API surface
// (C4 model, workspace_optimized_v15.dsl) that an EMR uses. Names follow the model:
//   ClinicCommercial API  Create Customer, Get Customers, Get Items (with inventory)
//   Job API               Create Job, Post Item To Job, Job Reimbursement, Co-Payment Invoice, Get Job Total Amount
//   Job Queue             Process Job Invoice (invoices completed jobs on a schedule)
//   API Log               every inbound and outbound call
//   Mapping Setup         an EMR may send its own codes with a sourceType; BC resolves them (ADR-0001 rev. 2)
// Callers reach it through the gateway (../gateway), never directly. The Mapping Setup and Integration
// Exceptions pages (/setup, and the page at /) stand in for BC's own UI, where Finance works.
import express from 'express';
import path from 'node:path';
import fs from 'node:fs';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { openDb, DB_PATH } from './db.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT ?? 4100);
const JOB_QUEUE_MS = Number(process.env.BC_JOB_QUEUE_MS ?? 15000);
// BC's own subscription key, used when it calls out through the gateway (webhooks).
const GATEWAY_KEY = process.env.BC_GATEWAY_KEY ?? 'bc-dev-key';

// The folder of the database actually used (BC_DB on Render points to the disk; /app is read-only there).
fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
const db = openDb();

// Failure injection, to exercise the EMR's retries. Applies to POSTs only.
// Half the failures happen before BC does anything (503); the other half after BC has committed,
// with a response so slow that the gateway gives up (504). The second kind is why every POST is idempotent.
const chaos = { failureRate: Number(process.env.BC_FAILURE_RATE ?? 0) };

const now = () => new Date().toISOString();
const round = (n) => Math.round(n * 100) / 100;

class HttpError extends Error {
  constructor(status, message, code) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

/**
 * Mapping Setup: an external code from an EMR → the BC value. A missing mapping is recorded as an integration
 * exception for Finance and answered with 422 MAPPING_MISSING, so the caller can park the message and try again
 * once the mapping exists.
 */
function resolve(sourceType, kind, external, path) {
  if (!external) throw new HttpError(400, `An external ${kind} code is required with sourceType`);
  const row = db.prepare('SELECT local_value FROM mapping_setup WHERE source_type = ? AND kind = ? AND external_value = ?')
    .get(sourceType, kind, external);
  if (row) return row.local_value;
  raiseException(sourceType, kind, external, path);
  throw new HttpError(422, `No Mapping Setup for ${sourceType} ${kind} "${external}"`, 'MAPPING_MISSING');
}

/** Lists (or counts again) an integration exception for a person in BC to fix: a missing mapping or missing stock. */
function raiseException(sourceType, kind, external, path) {
  const ts = now();
  db.prepare(
    `INSERT INTO integration_exceptions (source_type, kind, external_value, status, occurrences, first_seen, last_seen, last_path)
     VALUES (?, ?, ?, 'Open', 1, ?, ?, ?)
     ON CONFLICT (source_type, kind, external_value) DO UPDATE SET
       status = 'Open', occurrences = occurrences + 1, last_seen = excluded.last_seen, last_path = excluded.last_path, resolved_at = NULL`,
  ).run(sourceType, kind, external, ts, ts, path);
}

/** Stock arrived for an item at a location: its open stock exceptions are resolved (UC-04). */
function resolveStockExceptions(itemNo, location) {
  db.prepare(
    "UPDATE integration_exceptions SET status = 'Resolved', resolved_at = ? WHERE kind = 'stock' AND external_value = ? AND status = 'Open'",
  ).run(now(), `${itemNo}@${location}`);
}

/** Next number in a series, e.g. C00001, J00001, SI-00001 (BC "No. Series"). */
function nextNo(table, prefix) {
  const n = db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n + 1;
  return `${prefix}${String(n).padStart(5, '0')}`;
}

function getJob(no) {
  const job = db.prepare('SELECT * FROM jobs WHERE no = ?').get(no);
  if (!job) throw new HttpError(404, `Job ${no} does not exist`);
  return job;
}

function openJob(no) {
  const job = getJob(no);
  if (job.status !== 'Open') throw new HttpError(409, `Job ${no} is ${job.status}; only Open jobs can be posted to`);
  return job;
}

/** Idempotency: a POST that repeats an externalId gets the record it created the first time. */
function existing(table, externalId, res) {
  if (!externalId) throw new HttpError(400, 'externalId is required');
  const row = db.prepare(`SELECT * FROM ${table} WHERE external_id = ?`).get(externalId);
  if (row) res.set('x-idempotent-replay', 'true');
  return row;
}

function transaction(fn) {
  db.exec('BEGIN');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}

const customerJson = (c) => ({ no: c.no, externalId: c.external_id, name: c.name, address: c.address, createdAt: c.created_at });
const jobJson = (j) => ({
  no: j.no, externalId: j.external_id, customerNo: j.customer_no, description: j.description,
  jobTemplate: j.job_template, status: j.status, createdAt: j.created_at, updatedAt: j.updated_at,
  sourceType: j.source_type ?? null, emrPatientId: j.emr_patient_id ?? null, emrCaseNo: j.emr_case_no ?? null,
  locationCode: j.clinic_code ?? null,
});

function jobDetail(no) {
  const job = getJob(no);
  const itemUsage = db.prepare(
    `SELECT e.id, e.external_id AS externalId, e.item_no AS itemNo, i.description, e.qty AS quantity,
            e.unit_price AS unitPrice, ROUND(e.qty * e.unit_price, 2) AS amount, e.serial_no AS serialNo,
            e.location, e.posted_at AS postedAt
     FROM job_ledger_entries e JOIN items i ON i.no = e.item_no WHERE e.job_no = ? ORDER BY e.id`,
  ).all(no);
  const planningLines = db.prepare(
    `SELECT id, external_id AS externalId, line_type AS lineType, bill_to AS billTo, amount, invoice_no AS invoiceNo, created_at AS createdAt
     FROM job_planning_lines WHERE job_no = ? ORDER BY id`,
  ).all(no);
  const invoices = db.prepare(
    'SELECT no, bill_to AS billTo, amount, posted_at AS postedAt FROM sales_invoices WHERE job_no = ? ORDER BY no',
  ).all(no);
  const sum = (rows) => round(rows.reduce((s, r) => s + r.amount, 0));
  return {
    ...jobJson(job),
    itemUsage,
    planningLines,
    invoices,
    // Get Job Total Amount API
    totals: { usage: sum(itemUsage), billable: sum(planningLines), invoiced: sum(invoices) },
  };
}

const app = express();
app.use(express.json());
app.use(express.static(path.join(here, '..', 'public')));

// API Log: every call, with the correlation id the gateway assigned.
app.use((req, res, next) => {
  const started = Date.now();
  res.on('finish', () => {
    if (req.path === '/health' || req.path.startsWith('/admin') || req.path.startsWith('/setup') || req.path.startsWith('/purchasing')) return;
    // Reads from BC's own pages (not through the gateway) are not integration traffic.
    if (req.method === 'GET' && !req.get('x-consumer')) return;
    db.prepare(
      `INSERT INTO api_log (at, direction, method, path, status, correlation_id, consumer, duration_ms, error)
       VALUES (?, 'in', ?, ?, ?, ?, ?, ?, ?)`,
    ).run(now(), req.method, req.originalUrl, res.statusCode, req.get('x-correlation-id') ?? null,
      req.get('x-consumer') ?? null, Date.now() - started, res.locals.error ?? null);
  });
  next();
});

app.use((req, res, next) => {
  // Only integration calls fail; BC's own pages (setup, purchasing) and the simulation controls always work.
  if (req.method !== 'POST' || req.path.startsWith('/admin') || req.path.startsWith('/setup') || req.path.startsWith('/purchasing') || Math.random() >= chaos.failureRate) return next();
  if (Math.random() < 0.5) {
    res.locals.error = 'Injected failure before processing';
    return res.status(503).json({ error: 'Service temporarily unavailable (injected failure)' });
  }
  // Commit normally, but hold the response past the gateway's timeout.
  res.locals.error = 'Injected slow response after commit';
  const json = res.json.bind(res);
  res.json = (body) => {
    setTimeout(() => json(body), 7000);
    return res;
  };
  next();
});

const route = (handler) => (req, res) => {
  try {
    const result = handler(req, res);
    res.status(req.method === 'POST' && !res.get('x-idempotent-replay') ? 201 : 200).json(result);
  } catch (e) {
    if (!(e instanceof HttpError)) console.error(e);
    res.locals.error = e.message;
    res.status(e.status ?? 500).json({ error: e.message, code: e.code });
  }
};

app.get('/health', (_req, res) => res.json({ status: 'UP', system: 'Business Central (simulated)' }));

// ---- ClinicCommercial API ----

// With ?sourceType=X each item also lists the EMR's own codes for it (from Mapping Setup), so the EMR side
// can update its articles without keeping a mapping of its own.
app.get('/cliniccommercial/items', route((req) => {
  const items = db.prepare(
    `SELECT i.no, i.description, i.item_category AS itemCategory, i.order_type AS orderType, i.hcpcs,
            i.unit_price AS unitPrice, i.tracking, COALESCE((SELECT SUM(qty) FROM item_stock WHERE item_no = i.no), 0) AS inventory,
            i.reorder_point AS reorderPoint, i.reorder_qty AS reorderQty,
            COALESCE((SELECT SUM(qty) FROM purchase_orders WHERE item_no = i.no AND status = 'Open'), 0) AS onOrder
     FROM items i ORDER BY i.no`,
  ).all().map((i) => {
    // Purchasing fields (UC-05): vendor, its phone, manufacturer and the purchase cost.
    const v = vendorOf({ order_type: i.orderType });
    return { ...i, vendor: v.name, vendorPhone: v.phone, manufacturer: v.manufacturer, unitCost: unitCostOf({ unit_price: i.unitPrice }) };
  });
  const { sourceType } = req.query;
  if (!sourceType) return items;
  const codes = db.prepare("SELECT external_value, local_value FROM mapping_setup WHERE source_type = ? AND kind = 'article'").all(sourceType);
  return items.map((i) => ({ ...i, externalCodes: codes.filter((c) => c.local_value === i.no).map((c) => c.external_value) }));
}));

app.get('/cliniccommercial/items/:no/stock', route((req) =>
  db.prepare('SELECT location, qty AS quantity FROM item_stock WHERE item_no = ? ORDER BY location').all(req.params.no)));

app.get('/cliniccommercial/customers', route(() =>
  db.prepare('SELECT * FROM customers ORDER BY no').all().map(customerJson)));

app.post('/cliniccommercial/customers', route((req, res) => {
  const { externalId, name, address } = req.body ?? {};
  const found = existing('customers', externalId, res);
  if (found) return customerJson(found);
  if (!name?.trim()) throw new HttpError(400, 'name is required');
  const no = nextNo('customers', 'C');
  db.prepare('INSERT INTO customers (no, external_id, name, address, created_at) VALUES (?, ?, ?, ?, ?)')
    .run(no, externalId, name.trim(), address ?? null, now());
  return customerJson(db.prepare('SELECT * FROM customers WHERE no = ?').get(no));
}));

// ---- Job API ----

app.get('/job/jobs', route(() =>
  db.prepare('SELECT * FROM jobs ORDER BY created_at DESC').all().map(jobJson)));

app.get('/job/jobs/:no', route((req) => jobDetail(req.params.no)));

// JobStatus (UC-03): the job behind an EMR case, by the EMR's externalId. Lets an EMR find its job number again,
// e.g. after a lost response, without keeping state of its own.
app.get('/job/jobStatus', route((req) => {
  const job = db.prepare('SELECT * FROM jobs WHERE external_id = ?').get(String(req.query.externalId ?? ''));
  if (!job) throw new HttpError(404, `No job for externalId ${req.query.externalId}`);
  const { totals } = jobDetail(job.no);
  return { jobNo: job.no, status: job.status, customerNo: job.customer_no, locationCode: job.clinic_code, totals };
}));

// Create Job. Link fields (UC-03): with a sourceType the EMR also sends its patient ID, its case number and its
// clinic code; BC resolves the clinic to a BC location through Mapping Setup (422 MAPPING_MISSING if Finance has
// not mapped it yet).
app.post('/job/jobs', route((req, res) => {
  const { externalId, customerNo, description, sourceType, externalPatientId, externalCaseNo, externalClinicCode } = req.body ?? {};
  const found = existing('jobs', externalId, res);
  if (found) return jobJson(found);
  if (!db.prepare('SELECT 1 FROM customers WHERE no = ?').get(customerNo ?? '')) {
    throw new HttpError(400, `Customer ${customerNo} does not exist`);
  }
  const clinicCode = sourceType && externalClinicCode ? resolve(sourceType, 'clinic', externalClinicCode, req.path) : null;
  // Create Job reads the job template from WS Integration Setup.
  const template = db.prepare("SELECT value FROM ws_integration_setup WHERE key = 'job_template'").get().value;
  const no = nextNo('jobs', 'J');
  const ts = now();
  db.prepare(
    `INSERT INTO jobs (no, external_id, customer_no, description, job_template, status, created_at, updated_at,
                       source_type, emr_patient_id, emr_case_no, clinic_code)
     VALUES (?, ?, ?, ?, ?, 'Open', ?, ?, ?, ?, ?, ?)`,
  ).run(no, externalId, customerNo, description ?? null, template, ts, ts,
    sourceType ?? null, externalPatientId ?? null, externalCaseNo ?? null, clinicCode);
  return jobJson(getJob(no));
}));

// Post Item To Job: a job journal line with serial tracking, which takes the item out of stock.
// Either BC values (itemNo, location) or, with a sourceType, the EMR's codes (externalItemCode, externalLocationCode).
// UC-04: without a location, the job's own location (set by Create Job from the clinic) is used. A serial number is
// used once per item. Missing stock is an integration exception for Procurement (409 INSUFFICIENT_STOCK), resolved
// when stock is received, so the EMR can wait and try again.
app.post('/job/jobs/:no/itemUsage', route((req, res) => {
  const { externalId, quantity = 1, serialNo, sourceType } = req.body ?? {};
  const found = existing('job_ledger_entries', externalId, res);
  if (found) return found;
  const job = openJob(req.params.no);
  const itemNo = sourceType ? resolve(sourceType, 'article', req.body.externalItemCode, req.path) : req.body.itemNo;
  const location = sourceType && req.body.externalLocationCode
    ? resolve(sourceType, 'clinic', req.body.externalLocationCode, req.path)
    : req.body.location ?? job.clinic_code ?? 'MAIN';
  const item = db.prepare('SELECT * FROM items WHERE no = ?').get(itemNo ?? '');
  if (!item) throw new HttpError(400, `Item ${itemNo} does not exist`);
  if (!Number.isInteger(quantity) || quantity < 1) throw new HttpError(400, 'quantity must be a positive integer');
  if (item.tracking === 'serial' && !serialNo) throw new HttpError(400, `Serial No. is required for item ${itemNo}`);
  if (item.tracking === 'serial' && quantity !== 1) throw new HttpError(400, `Serial-tracked item ${itemNo} must be posted one unit per line`);
  if (item.tracking === 'serial') {
    const used = db.prepare('SELECT job_no FROM job_ledger_entries WHERE item_no = ? AND serial_no = ?').get(itemNo, serialNo);
    if (used) throw new HttpError(409, `Serial No. ${serialNo} of ${itemNo} is already posted to job ${used.job_no}`, 'SERIAL_IN_USE');
  }
  const stock = db.prepare('SELECT qty FROM item_stock WHERE item_no = ? AND location = ?').get(itemNo, location)?.qty ?? 0;
  if (stock < quantity) {
    raiseException(job.source_type ?? sourceType ?? 'EMR', 'stock', `${itemNo}@${location}`, req.path);
    throw new HttpError(409, `Insufficient inventory: ${itemNo} has ${stock} at ${location}, ${quantity} needed`, 'INSUFFICIENT_STOCK');
  }
  return transaction(() => {
    const r = db.prepare(
      `INSERT INTO job_ledger_entries (external_id, job_no, item_no, qty, unit_price, serial_no, location, posted_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(externalId, job.no, itemNo, quantity, item.unit_price, serialNo ?? null, location, now());
    db.prepare('UPDATE item_stock SET qty = qty - ? WHERE item_no = ? AND location = ?').run(quantity, itemNo, location);
    db.prepare('UPDATE jobs SET updated_at = ? WHERE no = ?').run(now(), job.no);
    return db.prepare('SELECT * FROM job_ledger_entries WHERE id = ?').get(r.lastInsertRowid);
  });
}));

// Job Reimbursement: a planning line for the insurer's share. Invoiced later by the Job Queue.
app.post('/job/jobs/:no/reimbursement', route((req, res) => {
  const { externalId, amount, sourceType } = req.body ?? {};
  const found = existing('job_planning_lines', externalId, res);
  if (found) return found;
  const job = openJob(req.params.no);
  const billTo = sourceType ? resolve(sourceType, 'payer', req.body.externalPayerCode, req.path) : req.body.billTo;
  if (!billTo || !(amount > 0)) throw new HttpError(400, 'billTo and a positive amount are required');
  const r = db.prepare(
    `INSERT INTO job_planning_lines (external_id, job_no, line_type, bill_to, amount, created_at)
     VALUES (?, ?, 'reimbursement', ?, ?, ?)`,
  ).run(externalId, job.no, billTo, round(amount), now());
  return db.prepare('SELECT * FROM job_planning_lines WHERE id = ?').get(r.lastInsertRowid);
}));

// Co-Payment Invoice: a planning line for the patient's share, invoiced to the customer at once.
app.post('/job/jobs/:no/coPaymentInvoice', route((req, res) => {
  const { externalId, amount } = req.body ?? {};
  const found = existing('job_planning_lines', externalId, res);
  if (found) return found;
  const job = openJob(req.params.no);
  if (!(amount > 0)) throw new HttpError(400, 'A positive amount is required');
  return transaction(() => {
    const invoiceNo = nextNo('sales_invoices', 'SI-');
    db.prepare('INSERT INTO sales_invoices (no, job_no, bill_to, amount, posted_at) VALUES (?, ?, ?, ?, ?)')
      .run(invoiceNo, job.no, job.customer_no, round(amount), now());
    const r = db.prepare(
      `INSERT INTO job_planning_lines (external_id, job_no, line_type, bill_to, amount, invoice_no, created_at)
       VALUES (?, ?, 'co-payment', ?, ?, ?, ?)`,
    ).run(externalId, job.no, job.customer_no, round(amount), invoiceNo, now());
    return db.prepare('SELECT * FROM job_planning_lines WHERE id = ?').get(r.lastInsertRowid);
  });
}));

// Complete Job. Idempotent: completing a completed job is not an error.
app.post('/job/jobs/:no/complete', route((req, res) => {
  const job = getJob(req.params.no);
  if (job.status === 'Open') {
    db.prepare("UPDATE jobs SET status = 'Completed', updated_at = ? WHERE no = ?").run(now(), job.no);
  } else {
    res.set('x-idempotent-replay', 'true');
  }
  return jobJson(getJob(job.no));
}));

// ---- Webhook subscriptions (like BC's /subscriptions API) ----

app.get('/subscriptions', route(() =>
  db.prepare('SELECT id, notification_url AS notificationUrl, resource, created_at AS createdAt FROM subscriptions').all()));

app.post('/subscriptions', route((req, res) => {
  const { notificationUrl, resource = 'jobs' } = req.body ?? {};
  if (!notificationUrl) throw new HttpError(400, 'notificationUrl is required');
  let sub = db.prepare('SELECT * FROM subscriptions WHERE notification_url = ?').get(notificationUrl);
  if (sub) res.set('x-idempotent-replay', 'true');
  else {
    sub = { id: randomUUID(), notification_url: notificationUrl, resource, created_at: now() };
    db.prepare('INSERT INTO subscriptions (id, notification_url, resource, created_at) VALUES (?, ?, ?, ?)')
      .run(sub.id, sub.notification_url, sub.resource, sub.created_at);
  }
  return { id: sub.id, notificationUrl: sub.notification_url, resource: sub.resource, createdAt: sub.created_at };
}));

app.delete('/subscriptions/:id', route((req) => {
  db.prepare('DELETE FROM subscriptions WHERE id = ?').run(req.params.id);
  return { deleted: req.params.id };
}));

// ---- Mapping Setup and Integration Exceptions (BC pages, where Finance works) ----

const MAPPING_KINDS = ['article', 'payer', 'clinic'];

app.get('/setup/mappingSetup', route((req) =>
  db.prepare(
    `SELECT source_type AS sourceType, kind, external_value AS externalValue, local_value AS localValue, modified_at AS modifiedAt
     FROM mapping_setup WHERE (? IS NULL OR source_type = ?) ORDER BY source_type, kind, external_value`,
  ).all(req.query.sourceType ?? null, req.query.sourceType ?? null)));

app.put('/setup/mappingSetup', route((req) => {
  const { sourceType, kind, externalValue, localValue } = Object.fromEntries(
    Object.entries(req.body ?? {}).map(([k, v]) => [k, typeof v === 'string' ? v.trim() : v]));
  if (!sourceType || !MAPPING_KINDS.includes(kind) || !externalValue || !localValue) {
    throw new HttpError(400, 'sourceType, kind (article|payer|clinic), externalValue and localValue are required');
  }
  // BC validates what it can, so a mapping never points at an item or location that does not exist.
  if (kind === 'article' && !db.prepare('SELECT 1 FROM items WHERE no = ?').get(localValue)) throw new HttpError(400, `Item ${localValue} does not exist`);
  if (kind === 'clinic' && !db.prepare('SELECT 1 FROM item_stock WHERE location = ?').get(localValue)) throw new HttpError(400, `Location ${localValue} does not exist`);
  const ts = now();
  return transaction(() => {
    db.prepare('INSERT OR REPLACE INTO mapping_setup VALUES (?, ?, ?, ?, ?)').run(sourceType, kind, externalValue, localValue, ts);
    const r = db.prepare(
      "UPDATE integration_exceptions SET status = 'Resolved', resolved_at = ? WHERE source_type = ? AND kind = ? AND external_value = ? AND status = 'Open'",
    ).run(ts, sourceType, kind, externalValue);
    return { saved: { sourceType, kind, externalValue, localValue }, exceptionsResolved: Number(r.changes) };
  });
}));

app.get('/setup/integrationExceptions', route((req) =>
  db.prepare(
    `SELECT source_type AS sourceType, kind, external_value AS externalValue, status, occurrences,
            first_seen AS firstSeen, last_seen AS lastSeen, last_path AS lastPath, resolved_at AS resolvedAt
     FROM integration_exceptions WHERE (? IS NULL OR status = ?) ORDER BY status DESC, last_seen DESC`,
  ).all(req.query.status ?? null, req.query.status ?? null)));

// ---- Purchasing: replenishment (BC pages) ----
// A slice of what the Clinic ERP Template's Purchasing block does: items at or below their reorder point get a
// purchase suggestion (like BC's Requisition Worksheet), a suggestion becomes a purchase order, and receiving the
// order puts the items on stock (PO Receipt). Vendors are generic placeholders; real vendors come from Profisee.

// Made-up vendors per kind of device (real ones come from Profisee). Purchase cost is 55% of the sales price.
const VENDORS = {
  prosthesis: { name: 'Northwind Prosthetics', phone: '(617) 555-0110', manufacturer: 'Northwind Prosthetics' },
  orthosis: { name: 'Contoso Orthotics', phone: '(508) 555-0120', manufacturer: 'Contoso Orthotics' },
};
const vendorOf = (item) => VENDORS[item.order_type] ?? VENDORS.orthosis;
const vendorFor = (item) => vendorOf(item).name;
const unitCostOf = (item) => round(item.unit_price * 0.55);

const poJson = (p) => ({
  no: p.no, itemNo: p.item_no, description: p.description, location: p.location, quantity: p.qty, vendor: p.vendor,
  status: p.status, source: p.source, unitPrice: p.unit_price, amount: round(p.qty * (p.unit_price ?? 0)),
  createdAt: p.created_at, receivedAt: p.received_at,
});

/** Items whose stock plus what is already on order is at or below the reorder point. */
function suggestions() {
  return db.prepare(
    `SELECT i.no, i.description, i.order_type, i.unit_price, i.reorder_point, i.reorder_qty,
            COALESCE((SELECT SUM(qty) FROM item_stock WHERE item_no = i.no AND location = 'MAIN'), 0) AS stock,
            COALESCE((SELECT SUM(qty) FROM purchase_orders WHERE item_no = i.no AND status = 'Open'), 0) AS on_order
     FROM items i ORDER BY i.no`,
  ).all()
    .filter((i) => i.stock + i.on_order <= i.reorder_point)
    .map((i) => {
      // Order back up to reorder point + reorder quantity.
      const suggestedQty = Math.max(1, i.reorder_point + i.reorder_qty - i.stock - i.on_order);
      return {
        itemNo: i.no, description: i.description, location: 'MAIN', inventory: i.stock, onOrder: i.on_order,
        reorderPoint: i.reorder_point, reorderQty: i.reorder_qty, suggestedQty,
        vendor: vendorFor(i), unitPrice: i.unit_price, amount: round(suggestedQty * i.unit_price),
      };
    });
}

function createPo(itemNo, quantity, location, source, { unitCost = null, jobNo = null } = {}) {
  const item = db.prepare('SELECT * FROM items WHERE no = ?').get(itemNo ?? '');
  if (!item) throw new HttpError(400, `Item ${itemNo} does not exist`);
  if (!Number.isInteger(quantity) || quantity < 1) throw new HttpError(400, 'quantity must be a positive integer');
  const no = nextNo('purchase_orders', 'PO-');
  db.prepare(
    `INSERT INTO purchase_orders (no, item_no, location, qty, vendor, status, source, created_at, unit_cost, job_no)
     VALUES (?, ?, ?, ?, ?, 'Open', ?, ?, ?, ?)`,
  ).run(no, item.no, location, quantity, vendorFor(item), source, now(), unitCost, jobNo);
  return no;
}

// ---- Purchasing API: Order Item Request and Order Status (UC-05) ----
// The EMR's purchase order goes straight to BC through the gateway: no purchasing web app in between. BC stages the
// lines, validates each one (rules live in BC), turns valid lines into purchase orders and parks the rest for
// approval by Procurement. The EMR reads the status back (Order Status).

const MAX_COST_FACTOR = 1.2; // a price more than 20% above the agreed purchase cost needs approval

/** Checks one staged line. Returns null if valid, else the reason it needs approval. */
function lineProblem(line) {
  const item = db.prepare('SELECT * FROM items WHERE no = ?').get(line.itemNo ?? '');
  if (!item) return `Item ${line.itemNo} is not in BC (item creation via Profisee needed)`;
  if (!Number.isInteger(line.quantity) || line.quantity < 1) return 'Quantity must be a positive whole number';
  if (line.quantity > 20) return `Quantity ${line.quantity} is above the clinic limit of 20`;
  const agreed = unitCostOf(item);
  if (Number(line.unitCost) > agreed * MAX_COST_FACTOR) {
    return `Price ${round(line.unitCost)} is more than 20% above the agreed cost ${agreed}`;
  }
  return null;
}

function requestStatus(externalId) {
  const req = db.prepare('SELECT * FROM order_item_requests WHERE external_id = ?').get(externalId);
  if (!req) throw new HttpError(404, `No order item request ${externalId}`);
  const lines = db.prepare(
    `SELECT l.*, p.status AS po_status, p.received_at, i.description FROM order_item_request_lines l
     LEFT JOIN purchase_orders p ON p.no = l.po_no LEFT JOIN items i ON i.no = l.item_no
     WHERE l.request_id = ? ORDER BY l.id`,
  ).all(externalId).map((l) => ({
    externalId: l.external_id, itemNo: l.item_no, description: l.description, quantity: l.qty, unitCost: l.unit_cost, jobNo: l.job_no,
    // Line status as the EMR sees it: Received once BC has received the PO.
    status: l.po_status === 'Received' ? 'Received' : l.status, reason: l.reason, poNo: l.po_no, receivedAt: l.received_at,
  }));
  const st = lines.map((l) => l.status);
  const overall = st.every((s) => s === 'Received') ? 'Received'
    : st.some((s) => s === 'Pending Approval') ? 'Pending Approval'
      : st.every((s) => s === 'Rejected') ? 'Rejected'
        : st.some((s) => s === 'Received') ? 'Partially Received' : 'Ordered';
  return { externalId, sourceType: req.source_type, location: req.location, reference: req.reference, status: overall, lines };
}

// Order Item Request API. Idempotent by the request's externalId.
app.post('/purchase/orderItemRequests', route((req, res) => {
  const { externalId, sourceType, externalClinicCode, reference, lines } = req.body ?? {};
  if (!externalId) throw new HttpError(400, 'externalId is required');
  if (db.prepare('SELECT 1 FROM order_item_requests WHERE external_id = ?').get(externalId)) {
    res.set('x-idempotent-replay', 'true');
    return requestStatus(externalId);
  }
  if (!sourceType || !externalClinicCode) throw new HttpError(400, 'sourceType and externalClinicCode are required');
  if (!Array.isArray(lines) || !lines.length) throw new HttpError(400, 'At least one line is required');
  const location = resolve(sourceType, 'clinic', externalClinicCode, req.path);
  return transaction(() => {
    const ts = now();
    db.prepare('INSERT INTO order_item_requests (external_id, source_type, clinic_code, location, reference, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(externalId, sourceType, externalClinicCode, location, reference ?? null, ts);
    for (const line of lines) {
      if (!line.externalId) throw new HttpError(400, 'Every line needs an externalId');
      const problem = lineProblem(line);
      const poNo = problem ? null : createPo(line.itemNo, line.quantity, location, `${sourceType} ${reference ?? externalId}`,
        { unitCost: round(line.unitCost), jobNo: line.jobNo ?? null });
      db.prepare(
        `INSERT INTO order_item_request_lines (request_id, external_id, item_no, qty, unit_cost, job_no, status, reason, po_no, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(externalId, line.externalId, String(line.itemNo ?? ''), Number(line.quantity) || 0, round(Number(line.unitCost) || 0),
        line.jobNo ?? null, problem ? 'Pending Approval' : 'Ordered', problem, poNo, ts);
    }
    return requestStatus(externalId);
  });
}));

// Order Status API.
app.get('/purchase/orderItemRequests/:externalId', route((req) => requestStatus(req.params.externalId)));

// BC page (Procurement): lines waiting for approval, approve (creates the PO) or reject.
app.get('/purchasing/approvals', route(() =>
  db.prepare(
    `SELECT l.id, l.external_id AS externalId, l.request_id AS requestId, r.reference, r.source_type AS sourceType, r.location,
            l.item_no AS itemNo, i.description, l.qty AS quantity, l.unit_cost AS unitCost, l.reason, l.status, l.job_no AS jobNo,
            l.po_no AS poNo, l.created_at AS createdAt, l.decided_at AS decidedAt
     FROM order_item_request_lines l JOIN order_item_requests r ON r.external_id = l.request_id
     LEFT JOIN items i ON i.no = l.item_no
     ORDER BY l.status = 'Pending Approval' DESC, l.id DESC LIMIT 200`,
  ).all()));

app.post('/purchasing/approvals/:id/:decision', route((req) => {
  const line = db.prepare('SELECT l.*, r.location, r.source_type, r.reference FROM order_item_request_lines l JOIN order_item_requests r ON r.external_id = l.request_id WHERE l.id = ?').get(req.params.id);
  if (!line) throw new HttpError(404, 'Line not found');
  if (line.status !== 'Pending Approval') throw new HttpError(409, `Line is already ${line.status}`);
  if (!['approve', 'reject'].includes(req.params.decision)) throw new HttpError(400, 'Decision must be approve or reject');
  return transaction(() => {
    if (req.params.decision === 'reject') {
      db.prepare("UPDATE order_item_request_lines SET status = 'Rejected', decided_at = ? WHERE id = ?").run(now(), line.id);
      return { id: line.id, status: 'Rejected' };
    }
    // Approving accepts the price and quantity; the item must exist.
    const poNo = createPo(line.item_no, line.qty, line.location, `${line.source_type} ${line.reference ?? line.request_id} (approved)`,
      { unitCost: line.unit_cost, jobNo: line.job_no });
    db.prepare("UPDATE order_item_request_lines SET status = 'Ordered', po_no = ?, decided_at = ? WHERE id = ?").run(poNo, now(), line.id);
    return { id: line.id, status: 'Ordered', poNo };
  });
}));

const getPo = (no) => db.prepare(
  'SELECT p.*, i.description, i.unit_price FROM purchase_orders p JOIN items i ON i.no = p.item_no WHERE p.no = ?',
).get(no);

app.get('/purchasing/suggestions', route(() => suggestions()));

app.get('/purchasing/orders', route(() =>
  db.prepare(
    `SELECT p.*, i.description, i.unit_price FROM purchase_orders p JOIN items i ON i.no = p.item_no
     ORDER BY p.status = 'Received', p.created_at DESC`,
  ).all().map(poJson)));

// A purchase order for one item, by hand or from a suggestion.
app.post('/purchasing/orders', route((req) => {
  const { itemNo, quantity, location = 'MAIN' } = req.body ?? {};
  return poJson(getPo(createPo(itemNo, Number(quantity), location, 'Manual')));
}));

// "Carry Out Action Message": one purchase order per current suggestion.
app.post('/purchasing/suggestions/order', route(() => transaction(() =>
  suggestions().map((s) => poJson(getPo(createPo(s.itemNo, s.suggestedQty, s.location, 'Suggestion')))))));

// PO Receipt: the goods arrive and go on stock.
app.post('/purchasing/orders/:no/receive', route((req) => {
  const po = getPo(req.params.no);
  if (!po) throw new HttpError(404, `Purchase order ${req.params.no} does not exist`);
  if (po.status === 'Received') return poJson(po);
  return transaction(() => {
    db.prepare(
      'INSERT INTO item_stock (item_no, location, qty) VALUES (?, ?, ?) ON CONFLICT (item_no, location) DO UPDATE SET qty = qty + excluded.qty',
    ).run(po.item_no, po.location, po.qty);
    db.prepare("UPDATE purchase_orders SET status = 'Received', received_at = ? WHERE no = ?").run(now(), po.no);
    resolveStockExceptions(po.item_no, po.location);
    return poJson(getPo(po.no));
  });
}));

// Planning fields on the item card.
app.put('/purchasing/items/:no/planning', route((req) => {
  const { reorderPoint, reorderQty } = req.body ?? {};
  if (!db.prepare('SELECT 1 FROM items WHERE no = ?').get(req.params.no)) throw new HttpError(404, `Item ${req.params.no} does not exist`);
  if (!Number.isInteger(reorderPoint) || reorderPoint < 0 || !Number.isInteger(reorderQty) || reorderQty < 1) {
    throw new HttpError(400, 'reorderPoint (0 or more) and reorderQty (1 or more) must be whole numbers');
  }
  db.prepare('UPDATE items SET reorder_point = ?, reorder_qty = ? WHERE no = ?').run(reorderPoint, reorderQty, req.params.no);
  return { itemNo: req.params.no, reorderPoint, reorderQty };
}));

// ---- Admin (simulation only, not part of BC) ----

app.get('/admin/apiLog', route((req) =>
  db.prepare(
    `SELECT id, at, direction, method, path, status, correlation_id AS correlationId, consumer,
            duration_ms AS durationMs, error FROM api_log ORDER BY id DESC LIMIT ?`,
  ).all(Math.min(Number(req.query.limit ?? 50), 500))));

// Put stock back on the shelf, so simulated clinics do not run out of serial-tracked devices.
app.post('/admin/stock', route((req) => {
  const { itemNo, location = 'MAIN', quantity } = req.body ?? {};
  if (!db.prepare('SELECT 1 FROM items WHERE no = ?').get(itemNo ?? '')) throw new HttpError(400, `Item ${itemNo} does not exist`);
  if (!Number.isInteger(quantity) || quantity < 1) throw new HttpError(400, 'quantity must be a positive integer');
  db.prepare(
    'INSERT INTO item_stock (item_no, location, qty) VALUES (?, ?, ?) ON CONFLICT (item_no, location) DO UPDATE SET qty = qty + excluded.qty',
  ).run(itemNo, location, quantity);
  resolveStockExceptions(itemNo, location);
  return db.prepare('SELECT item_no AS itemNo, location, qty AS quantity FROM item_stock WHERE item_no = ? AND location = ?').get(itemNo, location);
}));

app.get('/admin/chaos', route(() => chaos));

app.post('/admin/chaos', route((req) => {
  const rate = Number(req.body?.failureRate);
  if (!(rate >= 0 && rate <= 1)) throw new HttpError(400, 'failureRate must be between 0 and 1');
  chaos.failureRate = rate;
  return chaos;
}));

// ---- Job Queue: Process Job Invoice ----

async function notify(event) {
  const subs = db.prepare("SELECT * FROM subscriptions WHERE resource = 'jobs'").all();
  for (const sub of subs) {
    for (let attempt = 1; attempt <= 3; attempt++) {
      const started = Date.now();
      let status = null;
      let error = null;
      try {
        const res = await fetch(sub.notification_url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'Ocp-Apim-Subscription-Key': GATEWAY_KEY },
          body: JSON.stringify(event),
          signal: AbortSignal.timeout(5000),
        });
        status = res.status;
        if (!res.ok) error = `HTTP ${res.status}`;
      } catch (e) {
        error = e.cause?.code ?? e.message;
      }
      db.prepare(
        `INSERT INTO api_log (at, direction, method, path, status, correlation_id, consumer, duration_ms, error)
         VALUES (?, 'out', 'POST', ?, ?, NULL, 'webhook', ?, ?)`,
      ).run(now(), sub.notification_url, status, Date.now() - started, error);
      if (!error) break;
      await new Promise((r) => setTimeout(r, attempt * 2000));
    }
  }
}

function processJobInvoices() {
  const jobs = db.prepare("SELECT * FROM jobs WHERE status = 'Completed'").all();
  for (const job of jobs) {
    const invoices = transaction(() => {
      const lines = db.prepare('SELECT * FROM job_planning_lines WHERE job_no = ? AND invoice_no IS NULL').all(job.no);
      for (const line of lines) {
        const invoiceNo = nextNo('sales_invoices', 'SI-');
        db.prepare('INSERT INTO sales_invoices (no, job_no, bill_to, amount, posted_at) VALUES (?, ?, ?, ?, ?)')
          .run(invoiceNo, job.no, line.bill_to, line.amount, now());
        db.prepare('UPDATE job_planning_lines SET invoice_no = ? WHERE id = ?').run(invoiceNo, line.id);
      }
      db.prepare("UPDATE jobs SET status = 'Invoiced', updated_at = ? WHERE no = ?").run(now(), job.no);
      return db.prepare('SELECT no, bill_to AS billTo, amount FROM sales_invoices WHERE job_no = ? ORDER BY no').all(job.no);
    });
    console.log(`Job Queue: invoiced ${job.no} (${invoices.length} invoice(s))`);
    notify({ resource: 'jobs', changeType: 'invoiced', jobNo: job.no, externalId: job.external_id, invoices, at: now() });
  }
}

setInterval(processJobInvoices, JOB_QUEUE_MS);

app.listen(PORT, () => console.log(`Business Central (simulated) on http://localhost:${PORT}`));
