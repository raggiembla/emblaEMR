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
import { openDb, DB_PATH, barcodeFor } from './db.js';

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
/** The next number in a series: highest existing + 1. (Not COUNT + 1: after Reset demo deletes rows in the middle,
 *  e.g. PO-00007 gone but PO-00008 kept, a count gives a number that is taken.) */
function nextNo(table, prefix) {
  const { n } = db.prepare(
    `SELECT COALESCE(MAX(CAST(SUBSTR(no, ?) AS INTEGER)), 0) AS n FROM ${table} WHERE no LIKE ? || '%'`,
  ).get(prefix.length + 1, prefix);
  return `${prefix}${String(n + 1).padStart(5, '0')}`;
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

const customerJson = (c) => ({
  no: c.no, externalId: c.external_id, name: c.name, address: c.address, createdAt: c.created_at,
  type: c.customer_type ?? 'Patient', priceGroup: c.cust_price_group ?? null,
});
const jobJson = (j) => ({
  no: j.no, externalId: j.external_id, customerNo: j.customer_no, description: j.description,
  jobTemplate: j.job_template, status: j.status, createdAt: j.created_at, updatedAt: j.updated_at,
  sourceType: j.source_type ?? null, emrPatientId: j.emr_patient_id ?? null, emrCaseNo: j.emr_case_no ?? null,
  locationCode: j.clinic_code ?? null,
  // Jakob's spec (1.12.2026): which API made the job, and the header fields from CreateUpdateJob.
  api: j.api ?? 'v1', resourceNo: j.resource_no ?? null, endingDate: j.ending_date ?? null, jobTotalPrice: j.job_total_price ?? null,
  warranty: !!j.warranty,
});

function jobDetail(no) {
  const job = getJob(no);
  const itemUsage = db.prepare(
    `SELECT e.id, e.external_id AS externalId, e.item_no AS itemNo, i.description, e.qty AS quantity,
            e.unit_price AS unitPrice, ROUND(e.qty * e.unit_price, 2) AS amount, e.serial_no AS serialNo,
            e.lot_no AS lotNo, COALESCE(e.source, 'EMR') AS source, e.location, e.posted_at AS postedAt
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
  // Spec jobs (CreateUpdateJob): the reimbursement lines and the amounts check.
  const v2 = job.api === 'v2' ? (() => {
    const { total, reimb, copay } = jobAmounts(no);
    return {
      reimbursementLines: reimbursementLines(no),
      amounts: { total, reimbursement: reimb, coPayment: copay, emr: job.job_total_price,
        difference: job.job_total_price == null ? null : round(job.job_total_price - total) },
      payments: db.prepare('SELECT * FROM customer_payments WHERE job_no = ? ORDER BY id').all(no).map((p) => paymentJson(p)),
    };
  })() : {};
  return {
    ...jobJson(job),
    ...v2,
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
// An item made from a catalog entry carries its real vendor (items.vendor, or item_vendor in joined rows).
const vendorFor = (item) => item.item_vendor ?? item.vendor ?? vendorOf(item).name;
const unitCostOf = (item) => round(item.unit_price * 0.55);

const poJson = (p) => ({
  no: p.no, itemNo: p.item_no, description: p.description, location: p.location, quantity: p.qty, vendor: p.vendor,
  status: p.status, source: p.source, unitPrice: p.unit_price, amount: round(p.qty * (p.unit_price ?? 0)),
  createdAt: p.created_at, receivedAt: p.received_at,
  jobNo: p.job_no ?? null, requestedDate: p.requested_date ?? null, promisedDate: p.promised_date ?? null,
  sentToVendor: p.sent_to_vendor !== 0,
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

function createPo(itemNo, quantity, location, source, { unitCost = null, jobNo = null, requestedDate = null, sentToVendor = true } = {}) {
  const item = db.prepare('SELECT * FROM items WHERE no = ?').get(itemNo ?? '');
  if (!item) throw new HttpError(400, `Item ${itemNo} does not exist`);
  if (!Number.isInteger(quantity) || quantity < 1) throw new HttpError(400, 'quantity must be a positive integer');
  const no = nextNo('purchase_orders', 'PO-');
  db.prepare(
    `INSERT INTO purchase_orders (no, item_no, location, qty, vendor, status, source, created_at, unit_cost, job_no, requested_date, sent_to_vendor)
     VALUES (?, ?, ?, ?, ?, 'Open', ?, ?, ?, ?, ?, ?)`,
  ).run(no, item.no, location, quantity, vendorFor(item), source, now(), unitCost, jobNo, requestedDate, sentToVendor ? 1 : 0);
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

// ---- UC-07 Purchase request in BC (1.12.2026) ----
// Jakob's "Purchase request" page, done as BC pages instead of a Purchase Module web app. The EMR opens the BC page
// /purchase-request.html?job=<BC job no.> (standard BC: a deep link to a page with a filter). The CPO searches BC items
// and catalog (nonstock) items from Profisee, fills the basket and the delivery fields, and sends. BC decides the path:
//   rule broken (e.g. qty over the clinic limit)  → On Hold, Procurement releases or cancels
//   Acute, or already ordered on the vendor's website → purchase order at once (Ordered); website = PO not sent
//   otherwise                                       → requisition worksheet (To Be Ordered), Procurement carries it out
// Vendor confirmation sets the promised date; receiving the PO makes the line Received. The EMR reads all of it through
// GetPurchaseStatuses (the only purchasing API on Jakob's list). Page calls are under /purchasing (BC's own UI).

const requestLineJson = (l) => ({
  id: l.id, requestNo: l.request_no, jobNo: l.job_no, resourceNo: l.resource_no, patientId: l.patient_id, location: l.location,
  itemNo: l.item_no, description: l.description, vendor: l.vendor, vendorItemNo: l.vendor_item_no ?? null,
  quantity: l.qty, unitCost: l.unit_cost, lineAmount: round(l.qty * l.unit_cost),
  status: l.po_status === 'Received' ? 'Received' : l.status, reason: l.reason, poNo: l.po_no,
  deliveryTo: l.delivery_to, deliveryNote: l.delivery_note, requestedDate: l.requested_date,
  acute: !!l.acute, orderedOnWebsite: !!l.ordered_on_website, sentToVendor: l.po_no ? l.sent_to_vendor !== 0 : null,
  promisedDate: l.promised_date ?? null, receivedAt: l.received_at ?? null, orderDate: l.po_created_at ?? null,
  createdAt: l.created_at, updatedAt: l.updated_at,
  newItemRequest: l.nir_no ? { no: l.nir_no, status: l.nir_status } : null,
});

const REQUEST_LINES_SQL = `
  SELECT l.*, r.job_no, r.resource_no, r.patient_id, r.location, r.delivery_to, r.delivery_note, r.requested_date, r.acute,
         r.ordered_on_website, COALESCE(i.description, n.description) AS description,
         COALESCE(i.vendor_item_no, n.vendor_item_no) AS vendor_item_no, i.order_type, COALESCE(i.vendor, n.vendor) AS item_vendor,
         n.no AS nir_no, n.status AS nir_status,
         p.status AS po_status, p.promised_date, p.received_at, p.sent_to_vendor, p.created_at AS po_created_at
  FROM purchase_request_lines l JOIN purchase_requests r ON r.no = l.request_no
  LEFT JOIN items i ON i.no = l.item_no LEFT JOIN purchase_orders p ON p.no = l.po_no
  LEFT JOIN new_item_requests n ON n.line_id = l.id`;

const requestLines = (where = '', ...args) =>
  db.prepare(`${REQUEST_LINES_SQL} ${where} ORDER BY l.id DESC`).all(...args)
    .map((l) => requestLineJson({ ...l, vendor: vendorFor(l) }));

const requestLine = (id) => {
  const l = db.prepare(`${REQUEST_LINES_SQL} WHERE l.id = ?`).get(id);
  if (!l) throw new HttpError(404, `Purchase request line ${id} does not exist`);
  return l;
};

/** BC's "Create Item" on a nonstock item: the catalog item becomes a BC item (once). Not stocked, so never suggested. */
function itemFromCatalog(entryNo) {
  const c = db.prepare('SELECT * FROM catalog_items WHERE entry_no = ?').get(entryNo ?? '');
  if (!c) throw new HttpError(400, `Catalog item ${entryNo} does not exist`);
  if (c.item_no) return c.item_no;
  // A Profisee entry becomes the clinic's NAV/BC item no. ("clinic NAV Code", e.g. 3100000097) when it has one.
  let no = `NSI-${c.entry_no.slice(3)}`;
  if (c.source === 'profisee') {
    const raw = db.prepare('SELECT data FROM profisee_items WHERE code = ?').get(c.profisee_code);
    const nav = raw ? JSON.parse(raw.data)['clinic NAV Code'] : null;
    const free = nav && !db.prepare('SELECT 1 FROM items WHERE no = ?').get(String(nav));
    no = free ? String(nav) : `PFI-${c.profisee_code.replace(/\|/g, '-')}`;
  }
  db.prepare(
    `INSERT INTO items (no, description, item_category, order_type, hcpcs, unit_price, tracking, reorder_point, reorder_qty, vendor_item_no, vendor)
     VALUES (?, ?, ?, ?, ?, ?, ?, -1, 1, ?, ?)`,
  ).run(no, c.description, c.item_category, c.order_type, c.hcpcs, round(c.unit_cost / 0.55), c.tracking, c.vendor_item_no,
    c.source === 'profisee' || c.source === 'request' ? c.vendor : null);
  db.prepare("INSERT OR IGNORE INTO item_stock VALUES (?, 'MAIN', 0)").run(no);
  db.prepare('INSERT OR IGNORE INTO item_references (reference_no, item_no) VALUES (?, ?)').run(barcodeFor(no), no);
  db.prepare('UPDATE catalog_items SET item_no = ? WHERE entry_no = ?').run(no, c.entry_no);
  return no;
}

/** Ordered at once (acute, or already ordered on the website) or to the requisition worksheet. */
function routeLine(lineId, request) {
  const line = db.prepare('SELECT * FROM purchase_request_lines WHERE id = ?').get(lineId);
  if (request.acute || request.ordered_on_website) {
    const poNo = createPo(line.item_no, line.qty, request.location, `Purchase request ${request.no}`,
      { unitCost: line.unit_cost, jobNo: request.job_no, requestedDate: request.requested_date, sentToVendor: !request.ordered_on_website });
    db.prepare("UPDATE purchase_request_lines SET status = 'Ordered', po_no = ?, reason = NULL, updated_at = ? WHERE id = ?").run(poNo, now(), lineId);
  } else {
    db.prepare("UPDATE purchase_request_lines SET status = 'To Be Ordered', reason = NULL, updated_at = ? WHERE id = ?").run(now(), lineId);
  }
}

const DELIVERY_TO = ['To clinician', 'To local production', 'Send to patient', 'Picked up', 'Appointment for testing/delivering'];

// The page header: the job the EMR opened the page for.
app.get('/purchasing/request/context', route((req) => {
  const job = getJob(String(req.query.job ?? ''));
  const customer = db.prepare('SELECT name FROM customers WHERE no = ?').get(job.customer_no);
  return { job: { ...jobJson(job), customerName: customer?.name ?? null }, deliveryTo: DELIVERY_TO,
    resources: db.prepare('SELECT no, name FROM resources ORDER BY no').all() };
}));

// Item search: BC items (with stock at the job's location) and catalog items from Profisee not yet in BC.
app.get('/purchasing/request/search', route((req) => {
  const q = String(req.query.q ?? '').trim().toLowerCase();
  const vendor = String(req.query.vendor ?? '');
  const location = String(req.query.location ?? 'MAIN');
  // Words, in any order: each must appear (BC items: as a substring; catalog: as a word prefix, through FTS5).
  const words = q.match(/[\p{L}\p{N}][\p{L}\p{N}\-./]*/gu) ?? [];
  // By reimbursement code (the prescription's HCPCS, e.g. L5981): only items that carry that billing code.
  const code = String(req.query.hcpcs ?? '').trim().toUpperCase().slice(0, 10);
  const match = (r) => {
    const hay = [r.no, r.description, r.vendorItemNo, r.hcpcs, r.vendor].map((v) => String(v ?? '').toLowerCase()).join(' ');
    return words.every((w) => hay.includes(w)) && (!vendor || r.vendor === vendor) && (!code || (r.hcpcs ?? '').toUpperCase() === code);
  };
  const items = db.prepare('SELECT * FROM items ORDER BY no').all().map((i) => ({
    kind: 'item', no: i.no, entryNo: null, description: i.description, vendor: vendorFor(i), vendorItemNo: i.vendor_item_no ?? null,
    hcpcs: i.hcpcs, unitCost: unitCostOf(i), inBc: true, tracking: i.tracking,
    stock: db.prepare('SELECT qty FROM item_stock WHERE item_no = ? AND location = ?').get(i.no, location)?.qty ?? 0,
  }));
  // The catalog (~120k rows with Profisee): full-text search through the FTS5 index (db.js), best matches first.
  // Each word is a prefix: "bala foot s22" → "bala"* "foot"* "s22"*. Without words: the first 200 in order.
  const ftsQuery = words.map((w) => `"${w.replace(/"/g, '')}"*`).join(' ');
  let catalogRows; let catalogTotal;
  if (ftsQuery) {
    const from = `FROM catalog_fts f JOIN catalog_items c ON c.rowid = f.rowid
      WHERE catalog_fts MATCH ? AND c.item_no IS NULL AND (? = '' OR c.vendor = ?) AND (? = '' OR upper(c.hcpcs) = ?)`;
    const args = [ftsQuery, vendor, vendor, code, code];
    catalogRows = db.prepare(`SELECT c.* ${from} ORDER BY bm25(catalog_fts, 10.0, 5.0, 1.0, 2.0, 1.0) LIMIT 200`).all(...args);
    catalogTotal = db.prepare(`SELECT COUNT(*) AS n ${from}`).get(...args).n;
  } else {
    const where = "WHERE item_no IS NULL AND (? = '' OR vendor = ?) AND (? = '' OR upper(hcpcs) = ?)";
    const args = [vendor, vendor, code, code];
    catalogRows = db.prepare(`SELECT * FROM catalog_items ${where} ORDER BY source, entry_no LIMIT 200`).all(...args);
    catalogTotal = db.prepare(`SELECT COUNT(*) AS n FROM catalog_items ${where}`).get(...args).n;
  }
  const catalog = catalogRows.map((c) => ({
    kind: 'catalog', no: null, entryNo: c.entry_no, description: c.description, vendor: c.vendor, vendorItemNo: c.vendor_item_no,
    hcpcs: c.hcpcs, unitCost: c.unit_cost, inBc: false, tracking: c.tracking, stock: null,
    source: c.source, currency: c.currency, vendorUnitCost: c.vendor_unit_cost, uom: c.uom,
  }));
  // Vendors to filter by: the simulation's own plus the catalog's (named ones first, then codes).
  const catalogVendors = db.prepare("SELECT DISTINCT vendor FROM catalog_items WHERE item_no IS NULL ORDER BY vendor GLOB '*[a-z]*' DESC, vendor").all().map((r) => r.vendor);
  // BC items are filtered here (a few hundred); catalog rows already matched in SQL (prefixes, so not re-filtered).
  const rows = [...items.filter(match), ...catalog];
  return { vendors: [...new Set([...Object.values(VENDORS).map((v) => v.name), ...catalogVendors])], rows,
    total: rows.filter((r) => r.inBc).length + catalogTotal };
}));

// Send: one request with its lines. BC checks each line and routes it.
app.post('/purchasing/requests', route((req) => {
  const b = req.body ?? {};
  const job = openJob(String(b.jobNo ?? ''));
  if (!Array.isArray(b.lines) || !b.lines.length) throw new HttpError(400, 'The basket is empty');
  if (b.deliveryTo && !DELIVERY_TO.includes(b.deliveryTo)) throw new HttpError(400, `Delivery must be one of: ${DELIVERY_TO.join(', ')}`);
  if (b.requestedDate && !/^\d{4}-\d{2}-\d{2}$/.test(b.requestedDate)) throw new HttpError(400, 'Requested delivery date must be YYYY-MM-DD');
  return transaction(() => {
    const ts = now();
    const no = nextNo('purchase_requests', 'PR-');
    const request = {
      no, job_no: job.no, resource_no: b.resourceNo ? String(b.resourceNo).slice(0, 20) : null, patient_id: job.emr_patient_id ?? null,
      location: job.clinic_code ?? 'MAIN', delivery_to: b.deliveryTo ?? null, delivery_note: b.deliveryNote ? String(b.deliveryNote).slice(0, 100) : null,
      requested_date: b.requestedDate ?? null, acute: b.acute ? 1 : 0, ordered_on_website: b.orderedOnWebsite ? 1 : 0,
    };
    db.prepare(
      `INSERT INTO purchase_requests (no, job_no, resource_no, patient_id, location, delivery_to, delivery_note, requested_date, acute, ordered_on_website, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(no, request.job_no, request.resource_no, request.patient_id, request.location, request.delivery_to, request.delivery_note,
      request.requested_date, request.acute, request.ordered_on_website, ts);
    for (const line of b.lines) {
      if (line.newItem) { newItemLine(request, line, ts); continue; }
      const itemNo = line.catalogEntryNo ? itemFromCatalog(line.catalogEntryNo) : line.itemNo;
      addItemLine(request, itemNo, Number(line.quantity), ts);
    }
    return { requestNo: no, lines: requestLines('WHERE l.request_no = ?', no) };
  });
}));

/** A line for an item BC has: checked against the clinic's rules (On Hold) or routed. Returns the line id. */
function addItemLine(request, itemNo, qty, ts, note = null) {
  const item = db.prepare('SELECT * FROM items WHERE no = ?').get(itemNo ?? '');
  if (!item) throw new HttpError(400, `Item ${itemNo} does not exist`);
  if (!Number.isInteger(qty) || qty < 1) throw new HttpError(400, `Quantity for ${item.no} must be a whole number of 1 or more`);
  // The cost is BC's agreed purchase cost; the CPO does not set prices.
  const problem = lineProblem({ itemNo: item.no, quantity: qty, unitCost: unitCostOf(item) });
  const r = db.prepare(
    `INSERT INTO purchase_request_lines (request_no, item_no, qty, unit_cost, status, reason, created_at, updated_at)
     VALUES (?, ?, ?, ?, 'Requested', ?, ?, ?)`,
  ).run(request.no, item.no, qty, unitCostOf(item), problem, ts, ts);
  const id = Number(r.lastInsertRowid);
  if (problem) db.prepare("UPDATE purchase_request_lines SET status = 'On Hold' WHERE id = ?").run(id);
  else routeLine(id, request);
  // A note (e.g. why BC used an existing item) is kept when the line isn't on hold for a rule.
  if (note && !problem) db.prepare('UPDATE purchase_request_lines SET reason = ? WHERE id = ?').run(note, id);
  return id;
}

// ---- UC-06 Item not in catalogue (3.12.2026, BC option) ----
// The CPO can't find the item and describes it on the request line (newItem). BC decides, by its own rules:
//   1. the vendor item no. is already a BC item or a catalog (Profisee) entry → that item is used (duplicate check)
//   2. one-time purchase within ONE_TIME_LIMIT → a catalog (nonstock) item, no new master data
//   3. otherwise → a New Item Request for the Master data team; the line waits as 'Pending Item Creation'
// Assumptions until the open questions are answered (who approves, the one-time limit, which fields are required).
const ONE_TIME_LIMIT = 500;
const TRACKING = ['none', 'lot', 'serial'];

function newItemLine(request, line, ts) {
  const n = line.newItem ?? {};
  const qty = Number(line.quantity);
  if (!Number.isInteger(qty) || qty < 1) throw new HttpError(400, 'Quantity for a new item must be a whole number of 1 or more');
  const missing = [['description', 'description'], ['vendor', 'vendor'], ['vendorItemNo', 'vendor item no.'], ['unitCost', 'expected cost'], ['tracking', 'tracking']]
    .filter(([k]) => n[k] === undefined || n[k] === null || String(n[k]).trim() === '').map(([, label]) => label);
  if (missing.length) throw new HttpError(400, `New item "${n.description ?? ''}": ${missing.join(', ')} required`);
  const unitCost = Number(n.unitCost);
  if (!(unitCost > 0)) throw new HttpError(400, 'Expected cost must be more than 0');
  if (!TRACKING.includes(n.tracking)) throw new HttpError(400, `Tracking must be one of: ${TRACKING.join(', ')}`);
  const vin = String(n.vendorItemNo).trim().slice(0, 40);
  const text = (v, max = 100) => (v === undefined || v === null || String(v).trim() === '' ? null : String(v).trim().slice(0, max));

  // 1. Duplicate check on the vendor item no.: an item BC has, or an entry in the catalog.
  const existing = db.prepare('SELECT no FROM items WHERE lower(vendor_item_no) = lower(?)').get(vin);
  const entry = !existing && db.prepare('SELECT entry_no FROM catalog_items WHERE item_no IS NULL AND lower(vendor_item_no) = lower(?) LIMIT 1').get(vin);
  if (existing || entry) {
    const itemNo = existing ? existing.no : itemFromCatalog(entry.entry_no);
    return addItemLine(request, itemNo, qty, ts, `Already in ${existing ? 'BC' : 'the catalog'}: used item ${itemNo} (vendor item no. ${vin})`);
  }

  // 2. One-time purchase: a nonstock (catalog) item, standard BC, no new master data.
  if (n.oneTime && unitCost * qty <= ONE_TIME_LIMIT) {
    const entryNo = `OT-${String(db.prepare("SELECT COUNT(*) AS n FROM catalog_items WHERE source = 'request'").get().n + 1).padStart(5, '0')}`;
    db.prepare(
      `INSERT INTO catalog_items (entry_no, vendor_item_no, description, vendor, manufacturer, item_category, order_type, hcpcs, unit_cost, tracking, item_no, source)
       VALUES (?, ?, ?, ?, ?, ?, 'supply', ?, ?, ?, NULL, 'request')`,
    ).run(entryNo, vin, text(n.description), text(n.vendor), text(n.manufacturer), text(n.category) ?? 'One-time purchase', text(n.hcpcs, 10), unitCost, n.tracking);
    return addItemLine(request, itemFromCatalog(entryNo), qty, ts, `One-time purchase (catalog item ${entryNo}, no new master data)`);
  }

  // 3. A New Item Request: the line waits, without an item no., for the Master data team.
  const nir = nextNo('new_item_requests', 'NIR-');
  const r = db.prepare(
    `INSERT INTO purchase_request_lines (request_no, item_no, qty, unit_cost, status, reason, created_at, updated_at)
     VALUES (?, NULL, ?, ?, 'Pending Item Creation', ?, ?, ?)`,
  ).run(request.no, qty, unitCost, `Waiting for the Master data team (${nir})`, ts, ts);
  db.prepare(
    `INSERT INTO new_item_requests (no, line_id, description, vendor, vendor_item_no, manufacturer, unit_cost, category, hcpcs, tracking,
                                    one_time, reason, status, requested_by, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Pending', ?, ?)`,
  ).run(nir, Number(r.lastInsertRowid), text(n.description), text(n.vendor), vin, text(n.manufacturer), unitCost, text(n.category),
    text(n.hcpcs, 10), n.tracking, n.oneTime ? 1 : 0, text(n.reason, 200), request.resource_no, ts);
  return Number(r.lastInsertRowid);
}

const nirJson = (n) => ({
  no: n.no, lineId: n.line_id, requestNo: n.request_no ?? null, jobNo: n.job_no ?? null, requestedBy: n.requested_by,
  description: n.description, vendor: n.vendor, vendorItemNo: n.vendor_item_no, manufacturer: n.manufacturer, unitCost: n.unit_cost,
  quantity: n.qty ?? null, category: n.category, hcpcs: n.hcpcs, tracking: n.tracking, oneTime: !!n.one_time, reason: n.reason,
  status: n.status, itemNo: n.item_no, decisionNote: n.decision_note, createdAt: n.created_at, decidedAt: n.decided_at,
});
const NIR_SQL = `SELECT n.*, l.request_no, l.qty, r.job_no FROM new_item_requests n
  JOIN purchase_request_lines l ON l.id = n.line_id JOIN purchase_requests r ON r.no = l.request_no`;
const getNir = (no) => {
  const n = db.prepare(`${NIR_SQL} WHERE n.no = ?`).get(no);
  if (!n) throw new HttpError(404, `New item request ${no} does not exist`);
  return n;
};

// The Master data team's list (BC back office, Purchasing tab).
app.get('/purchasing/newItemRequests', route(() =>
  db.prepare(`${NIR_SQL} ORDER BY n.status = 'Pending' DESC, n.created_at DESC LIMIT 200`).all().map(nirJson)));

// Approve: BC creates the item (and, in real life, syncs it to Profisee); the waiting line then routes like any line.
app.post('/purchasing/newItemRequests/:no/approve', route((req) => transaction(() => {
  const n = getNir(req.params.no);
  if (n.status !== 'Pending') throw new HttpError(409, `${n.no} is already ${n.status}`);
  const itemNo = `NI-${String(db.prepare("SELECT COUNT(*) AS c FROM items WHERE no LIKE 'NI-%'").get().c + 1).padStart(5, '0')}`;
  db.prepare(
    `INSERT INTO items (no, description, item_category, order_type, hcpcs, unit_price, tracking, reorder_point, reorder_qty, vendor_item_no, vendor)
     VALUES (?, ?, ?, 'supply', ?, ?, ?, -1, 1, ?, ?)`,
  ).run(itemNo, n.description, n.category ?? 'New item', n.hcpcs, round(n.unit_cost / 0.55), n.tracking, n.vendor_item_no, n.vendor);
  db.prepare("INSERT OR IGNORE INTO item_stock VALUES (?, 'MAIN', 0)").run(itemNo);
  db.prepare('INSERT OR IGNORE INTO item_references (reference_no, item_no) VALUES (?, ?)').run(barcodeFor(itemNo), itemNo);
  db.prepare("UPDATE new_item_requests SET status = 'Approved', item_no = ?, decision_note = ?, decided_at = ? WHERE no = ?")
    .run(itemNo, 'Item created in BC; synced to Profisee (simulated)', now(), n.no);
  // The waiting line gets the item and goes on: the clinic's rules, then the worksheet or a PO at once.
  const request = db.prepare('SELECT * FROM purchase_requests WHERE no = ?').get(n.request_no);
  const problem = lineProblem({ itemNo, quantity: n.qty, unitCost: n.unit_cost });
  db.prepare("UPDATE purchase_request_lines SET item_no = ?, status = 'Requested', reason = ?, updated_at = ? WHERE id = ?").run(itemNo, problem, now(), n.line_id);
  if (problem) db.prepare("UPDATE purchase_request_lines SET status = 'On Hold' WHERE id = ?").run(n.line_id);
  else routeLine(n.line_id, request);
  return nirJson(getNir(n.no));
})));

// Reject: the line is canceled with the Master data team's reason (e.g. "use item 10-1234").
app.post('/purchasing/newItemRequests/:no/reject', route((req) => transaction(() => {
  const n = getNir(req.params.no);
  if (n.status !== 'Pending') throw new HttpError(409, `${n.no} is already ${n.status}`);
  const reason = String(req.body?.reason ?? '').trim().slice(0, 200);
  if (!reason) throw new HttpError(400, 'Give a reason, e.g. which existing item to use');
  db.prepare("UPDATE new_item_requests SET status = 'Rejected', decision_note = ?, decided_at = ? WHERE no = ?").run(reason, now(), n.no);
  db.prepare("UPDATE purchase_request_lines SET status = 'Canceled', reason = ?, updated_at = ? WHERE id = ?").run(`New item rejected: ${reason}`, now(), n.line_id);
  return nirJson(getNir(n.no));
})));

// ---- Clinic Purchasing workspace (1.12.2026): Order history, Job summary, Received devices ----
// Replaces the remaining Purchase Module (ForMotion) screens with one BC page, /purchasing.html?job=&resource=.
// One call gives the page everything for its scope; the page filters, sorts and groups in the browser.
//   scope=job      the job's lines           scope=patient  all jobs of the job's patient (default)
//   scope=all      every line in the clinic (latest 500)
// "Delayed" (a PM status) is derived: ordered, not received, and the expected date (promised, else requested) passed.
app.get('/purchasing/workspace', route((req) => {
  // Without a job: the clinic's whole order history (the EMR's sidebar Purchasing → Clinic order history).
  const clinicOnly = !req.query.job;
  const job = clinicOnly ? null : getJob(String(req.query.job));
  const scope = clinicOnly ? 'all' : ['job', 'patient', 'all'].includes(req.query.scope) ? req.query.scope : 'patient';
  const today = new Date().toISOString().slice(0, 10);
  if (clinicOnly) {
    const lines = requestLines().slice(0, 500).map((l) => {
      const expected = l.promisedDate ?? l.requestedDate;
      const delayed = l.status === 'Ordered' && !!expected && expected < today;
      return { ...l, expectedDate: expected, delayed, displayStatus: delayed ? 'Delayed' : l.status };
    });
    const jobNos = [...new Set(lines.map((l) => l.jobNo))];
    const jobs = jobNos.map((no) => db.prepare('SELECT * FROM jobs WHERE no = ?').get(no)).filter(Boolean);
    return {
      today, scope, job: null,
      jobs: jobs.map((j) => ({ no: j.no, description: j.description, status: j.status, createdAt: j.created_at,
        location: j.clinic_code ?? 'MAIN', caseNo: j.emr_case_no ?? null, patientId: j.emr_patient_id ?? null, api: j.api ?? 'v1',
        customerName: db.prepare('SELECT name FROM customers WHERE no = ?').get(j.customer_no)?.name ?? null })),
      resources: db.prepare('SELECT no, name FROM resources ORDER BY no').all(),
      lines, usage: [],
    };
  }
  const patientJobs = job.emr_patient_id
    ? db.prepare('SELECT * FROM jobs WHERE emr_patient_id = ? ORDER BY created_at DESC').all(job.emr_patient_id)
    : [job];
  const jobNos = scope === 'job' ? [job.no] : patientJobs.map((j) => j.no);
  const inJobs = `IN (${jobNos.map(() => '?').join(',')})`;
  const lines = (scope === 'all' ? requestLines() : requestLines(`WHERE r.job_no ${inJobs}`, ...jobNos)).slice(0, 500).map((l) => {
    const expected = l.promisedDate ?? l.requestedDate;
    const delayed = l.status === 'Ordered' && !!expected && expected < today;
    return { ...l, expectedDate: expected, delayed, displayStatus: delayed ? 'Delayed' : l.status };
  });
  const usage = db.prepare(
    `SELECT e.id, e.job_no AS jobNo, e.item_no AS itemNo, i.description, e.qty AS quantity, e.unit_price AS unitPrice,
            e.serial_no AS serialNo, e.lot_no AS lotNo, COALESCE(e.source, 'EMR') AS source, e.location, e.posted_at AS postedAt,
            e.resource_no AS resourceNo
     FROM job_ledger_entries e JOIN items i ON i.no = e.item_no WHERE e.job_no ${inJobs} ORDER BY e.id DESC`,
  ).all(...jobNos);
  const customer = db.prepare('SELECT name FROM customers WHERE no = ?').get(job.customer_no);
  return {
    today, scope,
    job: { ...jobJson(job), customerName: customer?.name ?? null },
    jobs: patientJobs.map((j) => ({ no: j.no, description: j.description, status: j.status, createdAt: j.created_at,
      location: j.clinic_code ?? 'MAIN', caseNo: j.emr_case_no ?? null })),
    resources: db.prepare('SELECT no, name FROM resources ORDER BY no').all(),
    lines, usage,
  };
}));

// The lines for a job (the CPO's page) or all of them (Procurement's page).
app.get('/purchasing/requestLines', route((req) =>
  (req.query.job ? requestLines('WHERE r.job_no = ?', String(req.query.job)) : requestLines()).slice(0, 300)));

// Procurement: release a line on hold (it is routed as if it had passed), or cancel a line not yet ordered.
app.post('/purchasing/requestLines/:id/release', route((req) => {
  const l = requestLine(req.params.id);
  if (l.status !== 'On Hold') throw new HttpError(409, `Line is ${l.status}; only lines on hold can be released`);
  const request = db.prepare('SELECT * FROM purchase_requests WHERE no = ?').get(l.request_no);
  transaction(() => routeLine(l.id, request));
  return requestLineJson({ ...requestLine(l.id), vendor: vendorFor(l) });
}));

app.post('/purchasing/requestLines/:id/cancel', route((req) => {
  const l = requestLine(req.params.id);
  if (!['Requested', 'On Hold', 'To Be Ordered', 'Pending Item Creation'].includes(l.status)) throw new HttpError(409, `Line is ${l.status}; it can no longer be canceled`);
  db.prepare("UPDATE purchase_request_lines SET status = 'Canceled', updated_at = ? WHERE id = ?").run(now(), l.id);
  // A waiting new item request goes with it, so the Master data team doesn't create an item nobody needs.
  db.prepare("UPDATE new_item_requests SET status = 'Rejected', decision_note = 'Canceled by the clinic', decided_at = ? WHERE line_id = ? AND status = 'Pending'").run(now(), l.id);
  return requestLineJson({ ...requestLine(l.id), vendor: vendorFor(l) });
}));

// Requisition worksheet, "Carry Out Action Message": one purchase order per line To Be Ordered.
app.post('/purchasing/worksheet/carryOut', route(() => transaction(() => {
  const lines = db.prepare(
    `SELECT l.*, r.location, r.job_no, r.requested_date FROM purchase_request_lines l JOIN purchase_requests r ON r.no = l.request_no
     WHERE l.status = 'To Be Ordered' ORDER BY l.id`,
  ).all();
  return lines.map((l) => {
    const poNo = createPo(l.item_no, l.qty, l.location, `Purchase request ${l.request_no}`,
      { unitCost: l.unit_cost, jobNo: l.job_no, requestedDate: l.requested_date });
    db.prepare("UPDATE purchase_request_lines SET status = 'Ordered', po_no = ?, updated_at = ? WHERE id = ?").run(poNo, now(), l.id);
    return { lineId: l.id, poNo };
  });
})));

// The vendor confirms a delivery date (order confirmation): the PO gets the promised receipt date.
app.post('/purchasing/orders/:no/confirm', route((req) => {
  const po = getPo(req.params.no);
  if (!po) throw new HttpError(404, `Purchase order ${req.params.no} does not exist`);
  if (po.status !== 'Open') throw new HttpError(409, `Purchase order ${po.no} is already ${po.status}`);
  const date = String(req.body?.promisedDate ?? '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new HttpError(400, 'promisedDate must be YYYY-MM-DD');
  db.prepare('UPDATE purchase_orders SET promised_date = ? WHERE no = ?').run(date, po.no);
  return poJson(getPo(po.no));
}));

// GetPurchaseStatuses (integration API, through the gateway), with the field names from Jakob's page. Filters: jobNo,
// patientId, resourceNo (at least one). UC-05 order item request lines are included too, "Pending Approval" as On Hold.
app.get('/purchase/purchaseStatuses', route((req) => {
  const { jobNo, patientId, resourceNo } = req.query;
  if (!jobNo && !patientId && !resourceNo) throw new HttpError(400, 'Filter on jobNo, patientId or resourceNo');
  const conds = []; const args = [];
  if (jobNo) { conds.push('r.job_no = ?'); args.push(String(jobNo)); }
  if (patientId) { conds.push('r.patient_id = ?'); args.push(String(patientId)); }
  if (resourceNo) { conds.push('r.resource_no = ?'); args.push(String(resourceNo)); }
  const fromRequests = requestLines(`WHERE ${conds.join(' AND ')}`, ...args).map((l) => ({
    jobNo: l.jobNo, itemNo: l.itemNo, itemDescription: l.description, vendorItemNo: l.vendorItemNo, qty: l.quantity,
    unitCost: l.unitCost, lineAmount: l.lineAmount, vendorNo: l.vendor, requestedDeliveryDate: l.requestedDate,
    orderDate: l.orderDate ? l.orderDate.slice(0, 10) : null, expectedDeliveryDate: l.promisedDate ?? l.requestedDate,
    promisedDeliveryDate: l.promisedDate, deliveryDate: l.receivedAt ? l.receivedAt.slice(0, 10) : null, status: l.status,
    uom: 'PCS', patientID: l.patientId, resourceNo: l.resourceNo,
    // Beyond Jakob's list: where the line is in BC and why it waits.
    requestNo: l.requestNo, poNo: l.poNo, reason: l.reason, acute: l.acute, sentToVendor: l.sentToVendor,
  }));
  // UC-05 lines carry only a job no.
  const fromUc05 = !jobNo || patientId || resourceNo ? [] : db.prepare(
    `SELECT l.*, i.description, p.status AS po_status, p.created_at AS po_created_at, p.received_at, p.promised_date
     FROM order_item_request_lines l LEFT JOIN items i ON i.no = l.item_no LEFT JOIN purchase_orders p ON p.no = l.po_no
     WHERE l.job_no = ? ORDER BY l.id DESC`,
  ).all(String(jobNo)).map((l) => ({
    jobNo: l.job_no, itemNo: l.item_no, itemDescription: l.description, vendorItemNo: null, qty: l.qty, unitCost: l.unit_cost,
    lineAmount: round(l.qty * l.unit_cost), vendorNo: l.description ? vendorFor(db.prepare('SELECT * FROM items WHERE no = ?').get(l.item_no)) : null,
    requestedDeliveryDate: null, orderDate: l.po_created_at ? l.po_created_at.slice(0, 10) : null,
    expectedDeliveryDate: l.promised_date ?? null, promisedDeliveryDate: l.promised_date ?? null,
    deliveryDate: l.received_at ? l.received_at.slice(0, 10) : null,
    status: l.po_status === 'Received' ? 'Received' : l.status === 'Pending Approval' ? 'On Hold' : l.status === 'Rejected' ? 'Canceled' : l.status,
    uom: 'PCS', patientID: null, resourceNo: null, requestNo: l.request_id, poNo: l.po_no, reason: l.reason, acute: false, sentToVendor: null,
  }));
  return [...fromRequests, ...fromUc05];
}));

// ---- Jakob's EMR API spec (Confluence "API's in relation to EMR", aligned 1.12.2026) ----
// Field names as on his page. The older /cliniccommercial/customers and /job/jobs/* APIs stay for the ClinicBuddy
// adapter. Extensions beyond the spec are marked "ext." and listed in docs as proposals:
//   SourceType + CaseNo make CreateUpdateJob idempotent on create; externalId makes the other POSTs idempotent;
//   ExternalPatientId carries the EMR's pseudonymous patient ID (no name, ADR-0003).

const dateOnly = (v) => (v ? String(v).slice(0, 10) : null);
const isDate = (v) => /^\d{4}-\d{2}-\d{2}$/.test(String(v ?? ''));
const modifiedFilter = (q) => (q.dateModified ? String(q.dateModified).slice(0, 10) : null);

// Master data from BC
app.get('/cliniccommercial/getCustomers', route((req) => {
  const since = modifiedFilter(req.query);
  const clinic = req.query.clinicNo ? String(req.query.clinicNo) : null;
  return db.prepare(
    `SELECT * FROM customers WHERE customer_type = 'Payer' AND (? IS NULL OR clinic_no IN ('ALL', ?))
     AND (? IS NULL OR substr(modified_at, 1, 10) >= ?) ORDER BY no`,
  ).all(clinic, clinic, since, since).map((c) => ({
    ClinicNo: c.clinic_no, No: c.no, Name: c.name, Address: c.address, PostCode: c.post_code, City: c.city,
    BlockedStatus: c.blocked ? '1' : '0', CustPriceGroup: c.cust_price_group, TransferredCoPayment: c.transferred_copayment ? 'true' : 'false',
    NeedsApproval: c.needs_approval ? 'true' : 'false', CustomerComments: { CommentLine: '' },
  }));
}));

app.get('/cliniccommercial/getItems', route((req) => {
  const since = modifiedFilter(req.query);
  const codes = db.prepare('SELECT * FROM reimbursement_codes WHERE (? IS NULL OR substr(modified_at, 1, 10) >= ?) ORDER BY code').all(since, since)
    .map((r) => ({
      No: r.code, Description: r.description.slice(0, 50), BaseUnitOfMeasure: 'PCS', itemCatCode: r.item_cat_code, itemCatDescription: r.item_cat_description,
      ParentItemCategoryCode: r.parent_cat_code, ParentItemCategoryDescription: r.parent_cat_description, VendorItemNo: '', VendorNo: '', VendorName: '',
      PriceCalcGroup: r.code === 'COPAY' ? '' : 'HCPCS', BOMItem: 'false', VATPercent: '0', CoPaymentCode: r.copayment_code ? 'true' : 'false',
      Attributes: '', Substitutions: '',
    }));
  // Finished goods the EMR may sell. No date-modified column on items in the simulation: always all of them.
  const goods = db.prepare('SELECT * FROM items ORDER BY no').all().map((i) => ({
    No: i.no, Description: i.description.slice(0, 50), BaseUnitOfMeasure: 'PCS', itemCatCode: i.order_type === 'prosthesis' ? 'PROS' : 'ORTH',
    itemCatDescription: i.item_category, ParentItemCategoryCode: 'FG', ParentItemCategoryDescription: 'Finished goods', VendorItemNo: i.vendor_item_no ?? '',
    VendorNo: vendorFor(i), VendorName: vendorFor(i), PriceCalcGroup: '', BOMItem: 'false', VATPercent: '0', CoPaymentCode: 'false',
    Attributes: i.hcpcs ? `HCPCS ${i.hcpcs}` : '', Substitutions: '',
  }));
  return [...codes, ...goods];
}));

app.get('/cliniccommercial/getSalesPrices', route(() =>
  db.prepare('SELECT * FROM sales_prices ORDER BY item_no, sales_code').all().map((p) => ({
    itemNo: p.item_no, salesCode: p.sales_code, baseUnitPrice: p.base_unit_price, startingDate: p.starting_date ?? '', endingDate: p.ending_date ?? '',
  }))));

app.get('/cliniccommercial/getResources', route(() =>
  db.prepare('SELECT * FROM resources ORDER BY no').all().map((r) => ({
    no: r.no, name: r.name, baseUnitOfMeasure: r.base_uom, blockedStatus: !!r.blocked, unitPrice: r.unit_price,
  }))));

// Jobs, data to BC
const jobV2Json = (j) => ({
  JobNo: j.no, ClinicNo: j.clinic_code, ResourceNo: j.resource_no, CustomerNo: j.customer_no, CaseNo: j.emr_case_no, Description: j.description,
  StartingDate: j.starting_date, EndingDate: j.ending_date, JobTotalPrice: j.job_total_price, JobTypeIII_GD3: j.job_type,
  WarrantyReparation: !!j.warranty, CustomerApprover: j.customer_approver, ReferralNumber: j.referral_no, Status: j.status,
  SourceType: j.source_type, ExternalPatientId: j.emr_patient_id,
});

/** The price BC uses for a code on a job: the customer's price group, valid on the date, else the code's base price. */
function bcPrice(type, code, customerNo, date) {
  if (type === 'Resource') {
    const r = db.prepare('SELECT * FROM resources WHERE no = ?').get(code);
    if (!r) throw new HttpError(400, `Resource ${code} does not exist in BC`);
    return r.unit_price;
  }
  const rc = db.prepare('SELECT * FROM reimbursement_codes WHERE code = ?').get(code);
  if (!rc) {
    // Finished goods are also sold (GetItems has both): their sales price on the item card.
    const item = db.prepare('SELECT unit_price FROM items WHERE no = ?').get(code);
    if (item) return item.unit_price;
    throw new HttpError(400, `Reimbursement code ${code} does not exist in BC`, 'CODE_UNKNOWN');
  }
  const group = db.prepare('SELECT cust_price_group FROM customers WHERE no = ?').get(customerNo)?.cust_price_group;
  const p = db.prepare(
    `SELECT base_unit_price FROM sales_prices WHERE item_no = ? AND sales_code = ?
     AND (starting_date IS NULL OR starting_date = '' OR starting_date <= ?) AND (ending_date IS NULL OR ending_date = '' OR ending_date >= ?)`,
  ).get(code, group ?? '', date, date);
  return p?.base_unit_price ?? rc.base_price;
}

/** The job's reimbursement lines: the sum of every AddJobReimbursement call per type and code. */
function reimbursementLines(jobNo) {
  return db.prepare(
    `SELECT type, code, MAX(description) AS description, SUM(qty_delta) AS quantity,
            (SELECT unit_price FROM job_reimbursement_entries x WHERE x.job_no = e.job_no AND x.type = e.type AND x.code = e.code ORDER BY id DESC LIMIT 1) AS unitPrice,
            COUNT(*) AS calls, MAX(planning_date) AS planningDate
     FROM job_reimbursement_entries e WHERE job_no = ? GROUP BY type, code ORDER BY MIN(id)`,
  ).all(jobNo).map((l) => ({ ...l, quantity: round(l.quantity), lineAmount: round(l.quantity * l.unitPrice) }));
}

function jobAmounts(jobNo) {
  const job = getJob(jobNo);
  const reimb = reimbursementLines(jobNo).reduce((s, l) => s + l.lineAmount, 0);
  const copay = db.prepare("SELECT COALESCE(SUM(amount), 0) AS a FROM sales_invoices WHERE job_no = ? AND kind = 'co-payment'").get(jobNo).a;
  const total = round(job.warranty ? 0 : reimb + copay);
  return { job, total, reimb: round(reimb), copay: round(copay) };
}

app.post('/job/createUpdateJob', route((req, res) => {
  const b = req.body ?? {};
  const str = (k, max) => (b[k] == null || b[k] === '' ? null : String(b[k]).slice(0, max));
  for (const k of ['StartingDate', 'EndingDate']) if (b[k] && !isDate(dateOnly(b[k]))) throw new HttpError(400, `${k} must be a date (YYYY-MM-DD)`);
  if (b.CustomerNo && !db.prepare('SELECT 1 FROM customers WHERE no = ?').get(String(b.CustomerNo))) {
    throw new HttpError(400, `Customer ${b.CustomerNo} does not exist in BC (use GetCustomers)`, 'CUSTOMER_UNKNOWN');
  }
  if (b.ResourceNo && !db.prepare('SELECT 1 FROM resources WHERE no = ?').get(String(b.ResourceNo))) {
    throw new HttpError(400, `Resource ${b.ResourceNo} does not exist in BC (use GetResources)`, 'RESOURCE_UNKNOWN');
  }
  // Client* fields: only if BC must print the patient on an invoice. Kept apart, never on the customer.
  const clientKeys = ['ClientSocialSecurityNo', 'ClientName', 'ClientAddress', 'ClientAddress2', 'ClientCity', 'ClientPostCode'];
  const client = Object.fromEntries(clientKeys.filter((k) => b[k]).map((k) => [k, String(b[k]).slice(0, 50)]));

  if (!b.JobNo) {
    // Create. ext.: the same SourceType + CaseNo again returns the job already made (a lost response, a retry).
    const sourceType = str('SourceType', 20);
    const caseNo = str('CaseNo', 20);
    if (sourceType && caseNo) {
      const found = db.prepare('SELECT * FROM jobs WHERE source_type = ? AND emr_case_no = ? AND api = ?').get(sourceType, caseNo, 'v2');
      if (found) { res.set('x-idempotent-replay', 'true'); return jobV2Json(found); }
    }
    if (!b.CustomerNo) throw new HttpError(400, 'CustomerNo (the primary payer) is required');
    if (!b.ClinicNo) throw new HttpError(400, 'ClinicNo is required');
    const location = sourceType ? resolve(sourceType, 'clinic', String(b.ClinicNo), req.path)
      : (db.prepare('SELECT 1 FROM item_stock WHERE location = ?').get(String(b.ClinicNo)) ? String(b.ClinicNo) : null);
    if (!location) throw new HttpError(400, `Location ${b.ClinicNo} does not exist in BC`);
    const template = db.prepare("SELECT value FROM ws_integration_setup WHERE key = 'job_template'").get().value;
    const no = nextNo('jobs', 'J');
    const ts = now();
    db.prepare(
      `INSERT INTO jobs (no, external_id, customer_no, description, job_template, status, created_at, updated_at, source_type, emr_patient_id,
                         emr_case_no, clinic_code, resource_no, starting_date, ending_date, job_total_price, job_type, warranty, customer_approver,
                         referral_no, client_json, api)
       VALUES (?, ?, ?, ?, ?, 'Open', ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, 'v2')`,
    ).run(no, `v2:${sourceType ?? 'NONE'}:${caseNo ?? no}`, String(b.CustomerNo), str('Description', 50), template, ts, ts, sourceType,
      str('ExternalPatientId', 40), caseNo, location, str('ResourceNo', 20), dateOnly(b.StartingDate) ?? ts.slice(0, 10),
      b.JobTotalPrice == null ? null : Number(b.JobTotalPrice), str('JobTypeIII_GD3', 20), b.WarrantyReparation ? 1 : 0,
      str('CustomerApprover', 50), str('ReferralNumber', 30), Object.keys(client).length ? JSON.stringify(client) : null);
    // An EndingDate already on create: the case is done, so the job can be invoiced.
    if (b.EndingDate) db.prepare("UPDATE jobs SET ending_date = ?, status = 'Completed' WHERE no = ?").run(dateOnly(b.EndingDate), no);
    return jobV2Json(getJob(no));
  }

  // Update: only fields sent change. EndingDate = the case is delivered: the job is ready to invoice (Completed).
  const job = getJob(String(b.JobNo));
  if (job.status === 'Invoiced') throw new HttpError(409, `Job ${job.no} is already invoiced`);
  const set = {
    customer_no: b.CustomerNo, resource_no: b.ResourceNo, description: str('Description', 50), referral_no: str('ReferralNumber', 30),
    starting_date: dateOnly(b.StartingDate), ending_date: dateOnly(b.EndingDate), job_type: str('JobTypeIII_GD3', 20),
    job_total_price: b.JobTotalPrice == null ? undefined : Number(b.JobTotalPrice), customer_approver: str('CustomerApprover', 50),
    warranty: b.WarrantyReparation == null ? undefined : (b.WarrantyReparation ? 1 : 0),
    client_json: Object.keys(client).length ? JSON.stringify(client) : undefined,
  };
  return transaction(() => {
    for (const [col, v] of Object.entries(set)) if (v != null) db.prepare(`UPDATE jobs SET ${col} = ? WHERE no = ?`).run(v, job.no);
    if (b.EndingDate && job.status === 'Open') db.prepare("UPDATE jobs SET status = 'Completed' WHERE no = ?").run(job.no);
    db.prepare('UPDATE jobs SET updated_at = ? WHERE no = ?').run(now(), job.no);
    return jobV2Json(getJob(job.no));
  });
}));

// "Get CreateUpdateJob" in Jakob's picture: the job header.
app.get('/job/createUpdateJob', route((req) => jobV2Json(getJob(String(req.query.jobNo ?? '')))));

app.post('/job/addJobReimbursement', route((req, res) => {
  const b = req.body ?? {};
  if (b.externalId) {
    const found = db.prepare('SELECT * FROM job_reimbursement_entries WHERE external_id = ?').get(String(b.externalId));
    if (found) { res.set('x-idempotent-replay', 'true'); return reimbursementResult(found.job_no, found.type, found.code, found.id); }
  }
  const job = getJob(String(b.jobNo ?? ''));
  if (job.status === 'Invoiced') throw new HttpError(409, `Job ${job.no} is already invoiced`);
  const type = b.type ?? 'Item';
  if (!['Item', 'Resource'].includes(type)) throw new HttpError(400, 'type must be Item or Resource');
  const code = String(b.reimbursementCode ?? '').trim();
  if (!code) throw new HttpError(400, 'reimbursementCode is required');
  const qty = Number(b.quantity);
  if (!Number.isFinite(qty) || qty === 0) throw new HttpError(400, 'quantity must be a non-zero number (the change: + or -)');
  const date = isDate(b.planningDate) ? b.planningDate : now().slice(0, 10);
  // bcPrice also checks that the code (or resource) exists in BC, with or without an override.
  const bcUnitPrice = bcPrice(type, code, job.customer_no, date);
  const price = b.overridePrice ? Number(b.unitPrice) : bcUnitPrice;
  if (b.overridePrice && !(price >= 0)) throw new HttpError(400, 'unitPrice is required with overridePrice');
  const current = db.prepare('SELECT COALESCE(SUM(qty_delta), 0) AS q FROM job_reimbursement_entries WHERE job_no = ? AND type = ? AND code = ?')
    .get(job.no, type, code).q;
  if (current + qty < 0) throw new HttpError(409, `Quantity of ${code} on job ${job.no} would be ${current + qty}: it is ${current}`, 'NEGATIVE_QUANTITY');
  const r = db.prepare(
    `INSERT INTO job_reimbursement_entries (job_no, type, code, description, planning_date, qty_delta, unit_price, override_price, external_id, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(job.no, type, code, b.description ? String(b.description).slice(0, 50) : null, date, qty, round(price), b.overridePrice ? 1 : 0,
    b.externalId ? String(b.externalId) : null, now());
  db.prepare('UPDATE jobs SET updated_at = ? WHERE no = ?').run(now(), job.no);
  return reimbursementResult(job.no, type, code, Number(r.lastInsertRowid));
}));

function reimbursementResult(jobNo, type, code, entryId) {
  const line = reimbursementLines(jobNo).find((l) => l.type === type && l.code === code);
  return { entryNo: entryId, jobNo, type, reimbursementCode: code, quantityOnJob: line?.quantity ?? 0, unitPrice: line?.unitPrice ?? 0, lineAmount: line?.lineAmount ?? 0 };
}

// Co-payment: an invoice from the job to a secondary payer, posted at once. In BC it is billed to the one PATIENTS
// customer; the name and address, if sent, are printed on that invoice only (N/A when the EMR invoices the patient).
app.post('/job/createCoPaymentInvoice', route((req, res) => {
  const b = req.body ?? {};
  if (b.externalId) {
    const found = db.prepare("SELECT * FROM sales_invoices WHERE no = (SELECT invoice_no FROM job_planning_lines WHERE external_id = ?)").get(String(b.externalId));
    if (found) { res.set('x-idempotent-replay', 'true'); return coPayJson(found); }
  }
  const job = getJob(String(b.jobNo ?? ''));
  if (job.status === 'Invoiced') throw new HttpError(409, `Job ${job.no} is already invoiced`);
  const qty = Number(b.quantity ?? 1);
  const price = Number(b.unitPrice);
  if (!(qty > 0) || !(price > 0)) throw new HttpError(400, 'quantity and unitPrice must be positive');
  const itemNo = String(b.itemNo ?? 'COPAY');
  if (!db.prepare('SELECT 1 FROM reimbursement_codes WHERE code = ?').get(itemNo)) throw new HttpError(400, `Item ${itemNo} does not exist in BC`);
  if (b.documentDate && !isDate(b.documentDate)) throw new HttpError(400, 'documentDate must be YYYY-MM-DD');
  const amount = round(qty * price);
  return transaction(() => {
    const invoiceNo = nextNo('sales_invoices', 'SI-');
    db.prepare(
      `INSERT INTO sales_invoices (no, job_no, bill_to, amount, posted_at, kind, bill_to_name, bill_to_address, paid_amount)
       VALUES (?, ?, 'PATIENTS', ?, ?, 'co-payment', ?, ?, ?)`,
    ).run(invoiceNo, job.no, amount, b.documentDate ? `${b.documentDate}T12:00:00.000Z` : now(), b.name ? String(b.name).slice(0, 50) : null,
      [b.address, b.postCode].filter(Boolean).join(', ').slice(0, 80) || null, b.paid ? amount : 0);
    db.prepare(
      `INSERT INTO job_planning_lines (external_id, job_no, line_type, bill_to, amount, invoice_no, created_at)
       VALUES (?, ?, 'co-payment', 'PATIENTS', ?, ?, ?)`,
    ).run(b.externalId ? String(b.externalId) : `copay:${invoiceNo}`, job.no, amount, invoiceNo, now());
    return coPayJson(db.prepare('SELECT * FROM sales_invoices WHERE no = ?').get(invoiceNo));
  });
}));

const coPayJson = (i) => ({ invoiceNo: i.no, jobNo: i.job_no, customerNo: i.bill_to, name: i.bill_to_name, amount: i.amount, paid: i.paid_amount >= i.amount });

const PAYMENT_METHODS = { 0: 'Unknown', 1: 'Bank', 2: 'Cash', 3: 'Card', 4: 'Check' };
// Payment of a claim. externalInvoiceNo is the claim/invoice no. in the EMR, or the BC job no.; BC applies the payment
// to that job's invoices to the customer.
app.post('/job/createsCustomerPayment', route((req, res) => {
  const b = req.body ?? {};
  if (b.externalId) {
    const found = db.prepare('SELECT * FROM customer_payments WHERE external_id = ?').get(String(b.externalId));
    if (found) { res.set('x-idempotent-replay', 'true'); return paymentJson(found); }
  }
  const customerNo = String(b.customerNo ?? '');
  if (!db.prepare('SELECT 1 FROM customers WHERE no = ?').get(customerNo)) throw new HttpError(400, `Customer ${customerNo} does not exist in BC`);
  const amount = Number(b.paymentAmount);
  if (!(amount > 0)) throw new HttpError(400, 'paymentAmount must be positive');
  if (!isDate(b.paymentDate)) throw new HttpError(400, 'paymentDate must be YYYY-MM-DD');
  const ext = String(b.externalInvoiceNo ?? '');
  if (!ext) throw new HttpError(400, 'externalInvoiceNo is required');
  const method = typeof b.paymentMethod === 'number' ? PAYMENT_METHODS[b.paymentMethod] : String(b.paymentMethod ?? '');
  const methodName = Object.values(PAYMENT_METHODS).find((m) => m.toUpperCase() === String(method).toUpperCase());
  if (!methodName) throw new HttpError(400, 'paymentMethod must be 0-4 or Bank, Cash, Card, Check');
  const job = db.prepare('SELECT * FROM jobs WHERE no = ? OR emr_case_no = ? ORDER BY api DESC LIMIT 1').get(ext, ext);
  return transaction(() => {
    const r = db.prepare(
      `INSERT INTO customer_payments (external_invoice_no, customer_no, job_no, amount, payment_date, payment_batch_no, invoice_batch_no, payment_method, external_id, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(ext, customerNo, job?.no ?? null, round(amount), b.paymentDate, b.paymentBatchNo == null ? null : String(b.paymentBatchNo),
      b.invoiceBatchNo == null ? null : String(b.invoiceBatchNo), methodName, b.externalId ? String(b.externalId) : null, now());
    // Apply to the job's open invoices to this customer, oldest first.
    let left = amount;
    for (const inv of job ? db.prepare('SELECT * FROM sales_invoices WHERE job_no = ? AND bill_to = ? ORDER BY no').all(job.no, customerNo) : []) {
      const open = round(inv.amount - inv.paid_amount);
      if (open <= 0 || left <= 0) continue;
      const pay = Math.min(open, left);
      db.prepare('UPDATE sales_invoices SET paid_amount = paid_amount + ? WHERE no = ?').run(round(pay), inv.no);
      left = round(left - pay);
    }
    return paymentJson(db.prepare('SELECT * FROM customer_payments WHERE id = ?').get(r.lastInsertRowid), left);
  });
}));

const paymentJson = (p, unapplied = null) => ({
  entryNo: p.id, externalInvoiceNo: p.external_invoice_no, customerNo: p.customer_no, jobNo: p.job_no, paymentAmount: p.amount,
  paymentDate: p.payment_date, paymentMethod: p.payment_method, ...(unapplied != null && { unapplied }),
});

// Jobs, data from BC
app.get('/job/getJobAmounts', route((req) => {
  const { job, total, reimb, copay } = jobAmounts(String(req.query.jobNo ?? ''));
  return {
    jobTotalAmount: { Job: { JobNo: job.no, TotalAmt: String(total) } },
    // ext.: the EMR's total from CreateUpdateJob next to BC's, so the check is done once, in one place.
    emrJobTotalPrice: job.job_total_price, difference: job.job_total_price == null ? null : round(job.job_total_price - total),
    reimbursementAmount: reimb, coPaymentAmount: copay,
  };
}));

app.get('/job/getItemJobs', (req, res, next) => { req.url = req.url.replace('/job/getItemJobs', '/job/itemJobs'); next(); });

app.get('/job/getJobResourceUsages', route((req) => {
  const job = getJob(String(req.query.jobNo ?? ''));
  return reimbursementLines(job.no).filter((l) => l.type === 'Resource' && l.quantity > 0).map((l) => {
    const r = db.prepare('SELECT * FROM resources WHERE no = ?').get(l.code);
    const unitCost = round((r?.unit_price ?? l.unitPrice) * 0.77);
    return {
      systemID: `${job.no}:${l.code}`, jobNo: job.no, postingDate: l.planningDate, resourceCode: l.code, resourceName: r?.name ?? l.description,
      quantity: l.quantity, unitOfMeasureCode: r?.base_uom ?? 'HOUR', unitCostLCY: unitCost, totalCostLCY: round(unitCost * l.quantity),
    };
  });
}));

// The job page in BC: everything for one job under the spec, in one call.
app.get('/job/v2/:no', route((req) => {
  const { job, total, reimb, copay } = jobAmounts(req.params.no);
  return {
    header: jobV2Json(job), lines: reimbursementLines(job.no),
    entries: db.prepare('SELECT id, type, code, qty_delta AS qtyDelta, unit_price AS unitPrice, external_id AS externalId, created_at AS createdAt FROM job_reimbursement_entries WHERE job_no = ? ORDER BY id').all(job.no),
    invoices: db.prepare('SELECT no, bill_to AS billTo, bill_to_name AS name, amount, paid_amount AS paid, kind, posted_at AS postedAt FROM sales_invoices WHERE job_no = ? ORDER BY no').all(job.no),
    payments: db.prepare('SELECT * FROM customer_payments WHERE job_no = ? ORDER BY id').all(job.no).map((p) => paymentJson(p)),
    amounts: { total, reimbursement: reimb, coPayment: copay, emr: job.job_total_price, difference: job.job_total_price == null ? null : round(job.job_total_price - total) },
  };
}));

// ---- UC-08 Scan items to a job (1.12.2026) ----
// Jakob's "Process flow for scanning of Items" as a BC page (/scan-to-job.html?job=): the CPO scans a barcode, BC checks
// the item exists (Item References, type Bar Code), asks for a lot or serial no. if the item is tracked, lines are queued
// with an adjustable qty, and Submit posts them to the job (job journal, all lines or none). Used for items taken from
// the clinic's shelf; ordered items reach the job through purchasing. The EMR reads the result through GetItemJobs.

/**
 * GS1 element strings, as on real O&P labels (GS1-128 or GS1 DataMatrix). Supported AIs: (01) GTIN-14, (17) expiry
 * YYMMDD, (10) batch/lot, (21) serial. Two forms:
 *   human-readable  (01)05690892004818(17)271231(10)L2611-04
 *   raw from a scanner  ]C1 / ]d2 / ]Q3 prefix (optional), variable fields ended by the GS character (\x1d) or the end
 * Returns null if the code is not GS1 (a plain EAN-13 or item no.).
 */
const GS = '\x1d';
const GS1_FIXED = { '01': 14, '17': 6 };
const GS1_VARIABLE = { '10': 20, '21': 20 };
function parseGs1(code) {
  const out = {};
  if (code.startsWith('(')) {
    const re = /\((\d{2})\)([^(]*)/g;
    let m; let seen = 0;
    while ((m = re.exec(code))) { out[m[1]] = m[2].trim(); seen += m[0].length; }
    if (seen !== code.length) throw new HttpError(400, `Not a valid GS1 barcode: "${code}"`, 'GS1_INVALID');
  } else {
    let s = code.replace(/^\][A-Za-z]\d/, '');
    if (s === code && !code.includes(GS)) return null; // no symbology prefix and no GS: not GS1
    while (s.length) {
      if (s[0] === GS) { s = s.slice(1); continue; }
      const ai = s.slice(0, 2);
      if (GS1_FIXED[ai]) { out[ai] = s.slice(2, 2 + GS1_FIXED[ai]); s = s.slice(2 + GS1_FIXED[ai]); continue; }
      if (GS1_VARIABLE[ai]) {
        const end = s.indexOf(GS, 2);
        out[ai] = s.slice(2, end < 0 ? undefined : end).slice(0, GS1_VARIABLE[ai]);
        s = end < 0 ? '' : s.slice(end + 1);
        continue;
      }
      throw new HttpError(400, `Unsupported GS1 application identifier (${ai}) in "${code.replace(GS, '<GS>')}"`, 'GS1_INVALID');
    }
  }
  if (!out['01'] || !/^\d{14}$/.test(out['01'])) throw new HttpError(400, 'GS1 barcode without a valid GTIN (01)', 'GS1_INVALID');
  if (out['17'] && !/^\d{6}$/.test(out['17'])) throw new HttpError(400, 'GS1 expiry date (17) must be YYMMDD', 'GS1_INVALID');
  return {
    gtin: out['01'], lotNo: out['10'] || null, serialNo: out['21'] || null,
    // YYMMDD, day 00 = last day of the month (GS1 rule); 20xx is enough here.
    expiry: out['17'] ? (() => {
      const [y, m, d] = [Number(out['17'].slice(0, 2)), Number(out['17'].slice(2, 4)), Number(out['17'].slice(4, 6))];
      const day = d || new Date(Date.UTC(2000 + y, m, 0)).getUTCDate();
      return `20${out['17'].slice(0, 2)}-${out['17'].slice(2, 4)}-${String(day).padStart(2, '0')}`;
    })() : null,
  };
}

/** Human-readable GS1 string for an item, used for the test labels: GTIN-14 = '0' + EAN-13. */
const gs1Label = (ean13, { lotNo, serialNo, expiry } = {}) =>
  `(01)0${ean13}${expiry ? `(17)${expiry}` : ''}${lotNo ? `(10)${lotNo}` : ''}${serialNo ? `(21)${serialNo}` : ''}`;

function scanLookup(code, location) {
  const gs1 = parseGs1(code);
  // GTIN-14 with leading 0 = the EAN-13 in Item References.
  const refNo = gs1 ? gs1.gtin.replace(/^0/, '') : code;
  const ref = db.prepare('SELECT * FROM item_references WHERE reference_no = ?').get(refNo);
  const item = db.prepare('SELECT * FROM items WHERE no = ?').get(ref?.item_no ?? (gs1 ? '' : code.toUpperCase()));
  if (!item) throw new HttpError(404, `Item does not exist: no item or barcode "${gs1 ? gs1.gtin : code}" in BC`, 'ITEM_NOT_FOUND');
  const tracking = item.tracking ?? 'none';
  if (gs1?.expiry && gs1.expiry < now().slice(0, 10)) {
    throw new HttpError(409, `${item.no}${gs1.lotNo ? ` lot ${gs1.lotNo}` : ''} expired on ${gs1.expiry}: do not use it`, 'EXPIRED');
  }
  return {
    barcode: ref?.reference_no ?? null, itemNo: item.no, description: item.description, tracking,
    uom: ref?.uom ?? 'PCS', unitCost: unitCostOf(item), vendor: vendorFor(item),
    stock: db.prepare('SELECT qty FROM item_stock WHERE item_no = ? AND location = ?').get(item.no, location)?.qty ?? 0,
    // What the label already carried: the page then skips the lot/serial window.
    gs1: gs1 ? { lotNo: tracking === 'lot' ? gs1.lotNo : null, serialNo: tracking === 'serial' ? gs1.serialNo : null, expiry: gs1.expiry } : null,
  };
}

// Validate barcode: by barcode or item no.
app.get('/purchasing/scan/lookup', route((req) => {
  // Not trim(): the GS characters inside a raw GS1 string must survive; only leading space and a trailing newline go.
  const code = String(req.query.barcode ?? '').replace(/^\s+|[\r\n]+$/g, '');
  if (!code) throw new HttpError(400, 'barcode is required');
  return scanLookup(code, String(req.query.location ?? 'MAIN'));
}));

// Simulation helper for the page: barcodes to "scan" by clicking (a real clinic has a scanner and labels).
// Each item also gets a GS1 label: lot items with a lot and an expiry date, serial items with a serial no. not yet
// posted to any job (so every click scans a new unit).
app.get('/purchasing/scan/testBarcodes', route((req) => {
  const rows = db.prepare(
    `SELECT r.reference_no AS barcode, i.no AS itemNo, i.description, i.tracking,
            COALESCE((SELECT qty FROM item_stock WHERE item_no = i.no AND location = ?), 0) AS stock
     FROM item_references r JOIN items i ON i.no = r.item_no ORDER BY i.no`,
  ).all(String(req.query.location ?? 'MAIN'));
  const used = db.prepare('SELECT 1 FROM job_ledger_entries WHERE item_no = ? AND serial_no = ?');
  return rows.map((r) => {
    if (r.tracking === 'lot') {
      const lotNo = `L${r.itemNo.replace(/\D/g, '')}-${new Date().getUTCFullYear() % 100}11`;
      return { ...r, gs1: gs1Label(r.barcode, { expiry: '281231', lotNo }), gs1Expired: gs1Label(r.barcode, { expiry: '250630', lotNo: `${lotNo}X` }) };
    }
    if (r.tracking === 'serial') {
      let n = 1001;
      while (used.get(r.itemNo, `SN${r.itemNo.replace(/\D/g, '')}${n}`)) n++;
      return { ...r, gs1: gs1Label(r.barcode, { serialNo: `SN${r.itemNo.replace(/\D/g, '')}${n}` }) };
    }
    return { ...r, gs1: gs1Label(r.barcode) };
  });
}));

// Submit: post the queued lines to the job. Every line is checked first; one bad line stops the whole posting.
app.post('/purchasing/scan/post', route((req) => {
  const { jobNo, resourceNo, lines } = req.body ?? {};
  const job = openJob(String(jobNo ?? ''));
  if (!Array.isArray(lines) || !lines.length) throw new HttpError(400, 'Nothing scanned');
  const location = job.clinic_code ?? 'MAIN';
  const need = new Map(); // itemNo → qty needed
  const serialsInBatch = new Set();
  const checked = lines.map((l, i) => {
    const item = db.prepare('SELECT * FROM items WHERE no = ?').get(String(l.itemNo ?? ''));
    const where = `Line ${i + 1} (${l.itemNo})`;
    if (!item) throw new HttpError(400, `${where}: item does not exist`);
    const qty = Number(l.quantity);
    if (!Number.isInteger(qty) || qty < 1) throw new HttpError(400, `${where}: quantity must be a whole number of 1 or more`);
    const serialNo = l.serialNo ? String(l.serialNo).trim().slice(0, 50) : null;
    const lotNo = l.lotNo ? String(l.lotNo).trim().slice(0, 50) : null;
    if (item.tracking === 'serial') {
      if (!serialNo) throw new HttpError(400, `${where}: serial no. is required`);
      if (qty !== 1) throw new HttpError(400, `${where}: a serial-tracked item is posted one unit per line`);
      const key = `${item.no}|${serialNo}`;
      const used = db.prepare('SELECT job_no FROM job_ledger_entries WHERE item_no = ? AND serial_no = ?').get(item.no, serialNo);
      if (used || serialsInBatch.has(key)) throw new HttpError(409, `${where}: serial no. ${serialNo} is already posted${used ? ` to job ${used.job_no}` : ' in this scan'}`, 'SERIAL_IN_USE');
      serialsInBatch.add(key);
    }
    if (item.tracking === 'lot' && !lotNo) throw new HttpError(400, `${where}: lot no. is required`);
    need.set(item.no, (need.get(item.no) ?? 0) + qty);
    return { item, qty, serialNo: item.tracking === 'serial' ? serialNo : null, lotNo: item.tracking === 'lot' ? lotNo : null };
  });
  for (const [itemNo, qty] of need) {
    const stock = db.prepare('SELECT qty FROM item_stock WHERE item_no = ? AND location = ?').get(itemNo, location)?.qty ?? 0;
    if (stock < qty) throw new HttpError(409, `Insufficient inventory: ${itemNo} has ${stock} at ${location}, ${qty} scanned`, 'INSUFFICIENT_STOCK');
  }
  return transaction(() => {
    const batch = randomUUID().slice(0, 8);
    const ts = now();
    const posted = checked.map((c, i) => {
      const r = db.prepare(
        `INSERT INTO job_ledger_entries (external_id, job_no, item_no, qty, unit_price, serial_no, lot_no, location, posted_at, resource_no, source)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Scan')`,
      ).run(`scan:${batch}:${i + 1}`, job.no, c.item.no, c.qty, c.item.unit_price, c.serialNo, c.lotNo, location, ts,
        resourceNo ? String(resourceNo).slice(0, 20) : null);
      db.prepare('UPDATE item_stock SET qty = qty - ? WHERE item_no = ? AND location = ?').run(c.qty, c.item.no, location);
      return { entryNo: Number(r.lastInsertRowid), itemNo: c.item.no, quantity: c.qty, serialNo: c.serialNo, lotNo: c.lotNo };
    });
    db.prepare('UPDATE jobs SET updated_at = ? WHERE no = ?').run(ts, job.no);
    return { jobNo: job.no, posted };
  });
}));

// GetItemJobs ("JobItems" on Jakob's page): every item posted to a job, ordered or scanned, with his field names.
app.get('/job/itemJobs', route((req) => {
  const jobNo = String(req.query.jobNo ?? '');
  if (!jobNo) throw new HttpError(400, 'Filter on jobNo');
  return db.prepare(
    `SELECT e.*, i.description, i.vendor_item_no, i.order_type, i.vendor AS item_vendor, i.unit_price AS list_price FROM job_ledger_entries e
     JOIN items i ON i.no = e.item_no WHERE e.job_no = ? ORDER BY e.id`,
  ).all(jobNo).map((e) => {
    const unitCost = unitCostOf({ unit_price: e.list_price });
    return {
      systemID: String(e.id), jobNo: e.job_no, itemNo: e.item_no, itemDescription: e.description, vendorItemNo: e.vendor_item_no ?? null,
      vendorNo: vendorFor(e), vendorName: vendorFor(e), lotNo: e.lot_no ?? '', serialNo: e.serial_no ?? '', quantity: e.qty,
      unitCost, totalCost: round(unitCost * e.qty), postingDate: e.posted_at.slice(0, 10), uOM: 'PCS', locationCode: e.location,
      listPrice: e.list_price,
      // Beyond Jakob's list: how it got there and who did it.
      source: e.source ?? 'EMR', resourceNo: e.resource_no ?? null,
    };
  });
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
      // Spec jobs: the reimbursement lines (sum of AddJobReimbursement) become one planning line to the primary payer.
      // A warranty/reparation job sends no invoice to the payer.
      if (job.api === 'v2' && !job.warranty) {
        const amount = round(reimbursementLines(job.no).reduce((s, l) => s + l.lineAmount, 0));
        if (amount > 0) {
          db.prepare(
            `INSERT OR IGNORE INTO job_planning_lines (external_id, job_no, line_type, bill_to, amount, created_at)
             VALUES (?, ?, 'reimbursement', ?, ?, ?)`,
          ).run(`${job.no}:reimbursement`, job.no, job.customer_no, amount, now());
        }
      }
      const lines = db.prepare('SELECT * FROM job_planning_lines WHERE job_no = ? AND invoice_no IS NULL').all(job.no);
      for (const line of lines) {
        const invoiceNo = nextNo('sales_invoices', 'SI-');
        db.prepare("INSERT INTO sales_invoices (no, job_no, bill_to, amount, posted_at, kind) VALUES (?, ?, ?, ?, ?, 'payer')")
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

// ---- Demo reset (3.12.2026): the EMR's "Reset demo" button. Simulation only. ----
// Removes BC records made since `since` (default 1.12.2026): jobs and everything on them, purchase requests and their
// purchase orders (stock put back), items BC created from Profisee entries. Backs up the database first.
// Keeps older data, customers (the payers were created 1.12), the catalog and the API log.
app.post('/purchasing/demo/reset', route((req) => {
  const since = /^\d{4}-\d{2}-\d{2}/.test(String(req.body?.since ?? '')) ? String(req.body.since) : '2026-12-01';
  const dir = path.join(path.dirname(DB_PATH), 'backups');
  fs.mkdirSync(dir, { recursive: true });
  const backup = path.join(dir, `bc-before-demo-reset-${now().slice(0, 19).replace(/[:T]/g, '-')}.db`);
  db.exec(`VACUUM INTO '${backup.replace(/'/g, "''")}'`);
  return transaction(() => {
    const jobs = db.prepare('SELECT no FROM jobs WHERE created_at >= ?').all(since).map((r) => r.no);
    const inJobs = `(${jobs.map(() => '?').join(',') || "''"})`;
    const pos = db.prepare(`SELECT * FROM purchase_orders WHERE job_no IN ${inJobs} OR (source LIKE 'Purchase request %' AND created_at >= ?)`).all(...jobs, since);
    for (const p of pos.filter((x) => x.status === 'Received')) {
      db.prepare('UPDATE item_stock SET qty = qty - ? WHERE item_no = ? AND location = ?').run(p.qty, p.item_no, p.location);
    }
    const used = db.prepare(`SELECT * FROM job_ledger_entries WHERE job_no IN ${inJobs}`).all(...jobs);
    for (const e of used) db.prepare('UPDATE item_stock SET qty = qty + ? WHERE item_no = ? AND location = ?').run(e.qty, e.item_no, e.location);
    // UC-06: new item requests on those lines, and the items they created.
    const nirItems = db.prepare(`SELECT item_no FROM new_item_requests WHERE item_no IS NOT NULL AND line_id IN (SELECT id FROM purchase_request_lines
      WHERE request_no IN (SELECT no FROM purchase_requests WHERE job_no IN ${inJobs} OR created_at >= ?))`).all(...jobs, since).map((r) => r.item_no);
    db.prepare(`DELETE FROM new_item_requests WHERE line_id IN (SELECT id FROM purchase_request_lines
      WHERE request_no IN (SELECT no FROM purchase_requests WHERE job_no IN ${inJobs} OR created_at >= ?))`).run(...jobs, since);
    db.prepare(`DELETE FROM purchase_request_lines WHERE request_no IN (SELECT no FROM purchase_requests WHERE job_no IN ${inJobs} OR created_at >= ?)`).run(...jobs, since);
    db.prepare(`DELETE FROM purchase_requests WHERE job_no IN ${inJobs} OR created_at >= ?`).run(...jobs, since);
    for (const p of pos) db.prepare('DELETE FROM purchase_orders WHERE no = ?').run(p.no);
    for (const t of ['job_ledger_entries', 'job_reimbursement_entries', 'job_planning_lines', 'sales_invoices', 'customer_payments', 'order_item_request_lines']) {
      db.prepare(`DELETE FROM ${t} WHERE job_no IN ${inJobs}`).run(...jobs);
    }
    db.prepare(`DELETE FROM jobs WHERE no IN ${inJobs}`).run(...jobs);
    const made = [...db.prepare("SELECT item_no FROM catalog_items WHERE item_no IS NOT NULL AND source IN ('profisee', 'request')").all().map((r) => r.item_no), ...nirItems];
    for (const no of made) {
      for (const t of ['item_stock', 'item_references', 'sales_prices']) db.prepare(`DELETE FROM ${t} WHERE item_no = ?`).run(no);
      db.prepare('DELETE FROM items WHERE no = ?').run(no);
    }
    db.prepare("UPDATE catalog_items SET item_no = NULL WHERE source = 'profisee' AND item_no IS NOT NULL").run();
    // One-time purchases' catalog entries were made by the demo too.
    db.prepare("DELETE FROM catalog_items WHERE source = 'request'").run();
    console.log(`Demo reset since ${since}: ${jobs.length} job(s), ${pos.length} PO(s), ${made.length} item(s); backup ${backup}`);
    return { since, jobs, purchaseOrders: pos.map((p) => p.no), itemsRemoved: made, stockReversed: { receipts: pos.filter((x) => x.status === 'Received').length, postings: used.length }, backup };
  });
}));

// A failing run (e.g. the database locked by a script for longer than busy_timeout) is logged and retried on the
// next tick; it must never take the whole BC process down.
setInterval(() => {
  try { processJobInvoices(); } catch (e) { console.error(`Job queue: ${e.message}; retrying in ${JOB_QUEUE_MS / 1000} s`); }
}, JOB_QUEUE_MS);

app.listen(PORT, () => console.log(`Business Central (simulated) on http://localhost:${PORT}`));
