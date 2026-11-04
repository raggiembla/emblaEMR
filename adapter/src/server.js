// The ClinicBuddy → Business Central translator: option B of the HLA (ADR-0001 rev. 2), a thin, headless component
// in front of the shared BC contract (ADR-0002). It has no mapping and no business rules: BC owns both.
//
//   1. Poll    reads ClinicBuddy's event feed from a stored cursor. Each batch of events becomes BC messages in the
//              same transaction that moves the cursor, so a crash never loses or doubles an event.
//   2. Minimise  only what invoicing needs leaves ClinicBuddy: name, address and the patient id (ADR-0003).
//              No personnummer, phone or clinical text, and the customer payload is redacted once it is sent.
//   3. Send    ClinicBuddy's own codes with sourceType CLINICBUDDY; BC resolves them in its Mapping Setup. Through the
//              gateway (APIM), in order per case, with retries and backoff.
//              - BC says MAPPING_MISSING: the message is parked and tried again on a slow cycle. Finance adds the
//                mapping in BC and the case continues by itself; nobody touches this component.
//              - Any other error that cannot succeed: dead letter, which blocks its case until retried.
//   4. Sync    BC → ClinicBuddy master data (price, stock), initiated here: BC never pushes to an EMR. BC lists the
//              ClinicBuddy codes per item, so no mapping is kept here either.
//   5. Reconcile  compares every ClinicBuddy case with its BC job.
//
// In Azure, the message table and its retry loop would be Service Bus (with dead-lettering); the rest is a Function.
import express from 'express';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { openDb, SOURCE_TYPE } from './db.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT ?? 4600);
const CB_URL = process.env.CB_URL ?? 'http://localhost:4500';
const CB_API_KEY = process.env.CB_API_KEY ?? 'cb-dev-key';
const GATEWAY_URL = process.env.GATEWAY_URL ?? 'http://localhost:4200';
const GATEWAY_KEY = process.env.GATEWAY_KEY ?? 'cb-adapter-dev-key';
const POLL_MS = Number(process.env.POLL_MS ?? 2000);
const DISPATCH_MS = Number(process.env.DISPATCH_MS ?? 1000);
const SYNC_MS = Number(process.env.SYNC_MS ?? 60_000);
const MAX_ATTEMPTS = Number(process.env.MAX_ATTEMPTS ?? 8);
const PARK_RETRY_MS = Number(process.env.PARK_RETRY_MS ?? 30_000);

fs.mkdirSync(path.join(here, '..', 'data'), { recursive: true });
const db = openDb();

const now = () => new Date().toISOString();
const round = (n) => Math.round(n * 100) / 100;
const backoffSeconds = (attempts) => Math.min(60, 2 ** attempts);

class SendError extends Error {
  constructor(message, retryable, code) {
    super(message);
    this.retryable = retryable;
    this.code = code;
  }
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

// ---- Outbound calls ----

/** Business Central through the gateway. Network errors, timeouts, 408, 429 and 5xx are retryable; other 4xx are not. */
async function bc(method, urlPath, body) {
  let res;
  try {
    res = await fetch(`${GATEWAY_URL}/bc${urlPath}`, {
      method,
      headers: { 'Content-Type': 'application/json', 'Ocp-Apim-Subscription-Key': GATEWAY_KEY },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(8000),
    });
  } catch (e) {
    throw new SendError(`Gateway ${e.name === 'TimeoutError' ? 'timed out' : `unreachable (${e.cause?.code ?? e.message})`}`, true);
  }
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    const retryable = res.status >= 500 || res.status === 408 || res.status === 429;
    throw new SendError(`BC ${res.status}: ${data?.error ?? res.statusText}`, retryable, data?.code);
  }
  return data;
}

/** ClinicBuddy's own API. */
async function cb(method, urlPath, body) {
  const res = await fetch(`${CB_URL}${urlPath}`, {
    method,
    headers: { 'Content-Type': 'application/json', 'x-api-key': CB_API_KEY },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(8000),
  });
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new Error(`ClinicBuddy ${res.status}: ${data?.error ?? res.statusText}`);
  return data;
}

// ---- Links: ClinicBuddy id → BC number ----

const linkOf = (entity, cbId) => db.prepare('SELECT bc_no FROM links WHERE entity = ? AND cb_id = ?').get(entity, cbId)?.bc_no ?? null;
const link = (entity, cbId, bcNo) =>
  db.prepare('INSERT OR REPLACE INTO links (entity, cb_id, bc_no, linked_at) VALUES (?, ?, ?, ?)').run(entity, cbId, bcNo, now());

// ---- 1. Poll: ClinicBuddy events → BC messages ----

const state = (key, fallback) => db.prepare('SELECT value FROM state WHERE key = ?').get(key)?.value ?? fallback;
const setState = (key, value) => db.prepare('INSERT OR REPLACE INTO state (key, value) VALUES (?, ?)').run(key, String(value));

function enqueue(caseId, kind, payload, seq) {
  const ts = now();
  db.prepare(
    `INSERT INTO messages (case_id, kind, payload, status, attempts, next_attempt_at, source_seq, created_at)
     VALUES (?, ?, ?, 'pending', 0, ?, ?, ?)`,
  ).run(caseId, kind, JSON.stringify(payload), ts, seq, ts);
}

const customerQueued = (patientId) =>
  linkOf('patient', patientId) ||
  db.prepare("SELECT 1 FROM messages WHERE kind = 'customer.create' AND json_extract(payload, '$.patientId') = ?").get(patientId);

/** 2. Minimise: the BC customer gets name and billing address only (ADR-0003). */
const customerPayload = (p) => ({
  patientId: p.patient_id,
  externalId: `CB:P:${p.patient_id}`,
  name: `${p.first_name} ${p.last_name}`,
  address: [p.street, `${p.postcode ?? ''} ${p.city ?? ''}`.trim(), p.country].filter(Boolean).join(', '),
});

const pollState = { lastPollAt: null, lastError: null };

async function poll() {
  try {
    const after = Number(state('cursor', 0));
    const { events, last } = await cb('GET', `/api/events?after=${after}&limit=100`);
    // Patient data needed for new customers is read before the transaction (no awaits inside it).
    const patients = {};
    for (const e of events) {
      if (e.type === 'case.opened' && !patients[e.data.patientId]) patients[e.data.patientId] = await cb('GET', `/api/patients/${e.data.patientId}`);
    }
    transaction(() => {
      for (const e of events) translate(e, patients);
      setState('cursor', last);
    });
    pollState.lastPollAt = now();
    pollState.lastError = null;
    if (events.length) console.log(`Poll: ${events.length} event(s), cursor ${after} → ${last}`);
  } catch (e) {
    pollState.lastError = e.message;
  }
}

function translate(e, patients) {
  const d = e.data;
  switch (e.type) {
    case 'case.opened': {
      db.prepare('INSERT OR IGNORE INTO cb_cases (case_id, patient_id, clinic) VALUES (?, ?, ?)').run(d.caseId, d.patientId, d.clinic);
      if (!customerQueued(d.patientId)) enqueue(d.caseId, 'customer.create', customerPayload(patients[d.patientId]), e.seq);
      // Neutral job description: case id and clinic. The clinical note stays in ClinicBuddy (ADR-0003).
      enqueue(d.caseId, 'job.create', { patientId: d.patientId, externalId: `CB:A:${d.caseId}`, description: `ClinicBuddy ${d.caseId} · ${d.clinic}` }, e.seq);
      break;
    }
    case 'delivery.registered':
      enqueue(d.caseId, 'job.itemUsage', {
        externalId: `CB:L:${d.deliveryId}`, articleCode: d.articleCode, quantity: d.qty, serialNo: d.serialNo,
      }, e.seq);
      break;
    case 'charge.added':
      if (d.kind === 'payer') enqueue(d.caseId, 'job.reimbursement', { externalId: `CB:D:${d.chargeId}`, payerCode: d.payerCode, amount: d.amount }, e.seq);
      else enqueue(d.caseId, 'job.coPayment', { externalId: `CB:D:${d.chargeId}`, amount: d.amount }, e.seq);
      break;
    case 'case.closed':
      enqueue(d.caseId, 'job.complete', {}, e.seq);
      break;
    default:
      // Unknown event types are skipped on purpose: a new ClinicBuddy feature must not stop the integration.
      break;
  }
}

// ---- 3. Send ----

const jobNoFor = (caseId) => {
  const no = linkOf('case', caseId);
  if (!no) throw new SendError('No BC job for this case yet', true);
  return no;
};
const clinicOf = (caseId) => db.prepare('SELECT clinic FROM cb_cases WHERE case_id = ?').get(caseId)?.clinic;

const SEND = {
  'customer.create': async (_caseId, p) => {
    const c = await bc('POST', '/cliniccommercial/customers', { externalId: p.externalId, name: p.name, address: p.address });
    link('patient', p.patientId, c.no);
    return { result: `Customer ${c.no}`, redact: { patientId: p.patientId, externalId: p.externalId } };
  },
  'job.create': async (caseId, p) => {
    const customerNo = linkOf('patient', p.patientId);
    if (!customerNo) throw new SendError('Patient has no BC customer yet', true);
    const j = await bc('POST', '/job/jobs', { externalId: p.externalId, customerNo, description: p.description });
    link('case', caseId, j.no);
    return { result: `Job ${j.no}` };
  },
  'job.itemUsage': async (caseId, p) => {
    const e = await bc('POST', `/job/jobs/${jobNoFor(caseId)}/itemUsage`, {
      externalId: p.externalId, sourceType: SOURCE_TYPE, externalItemCode: p.articleCode, quantity: p.quantity,
      serialNo: p.serialNo ?? undefined, externalLocationCode: clinicOf(caseId),
    });
    return { result: `Ledger entry ${e.id} (${p.articleCode} → ${e.item_no})` };
  },
  'job.reimbursement': async (caseId, p) => {
    const l = await bc('POST', `/job/jobs/${jobNoFor(caseId)}/reimbursement`, {
      externalId: p.externalId, sourceType: SOURCE_TYPE, externalPayerCode: p.payerCode, amount: p.amount,
    });
    return { result: `Planning line ${l.id}` };
  },
  'job.coPayment': async (caseId, p) => {
    const l = await bc('POST', `/job/jobs/${jobNoFor(caseId)}/coPaymentInvoice`, { externalId: p.externalId, amount: p.amount });
    return { result: `Invoice ${l.invoice_no}` };
  },
  'job.complete': async (caseId) => {
    const j = await bc('POST', `/job/jobs/${jobNoFor(caseId)}/complete`, {});
    return { result: `Job ${j.no} ${j.status}` };
  },
};

// A message waits for every earlier message of its case, so BC sees them in order. A parked or dead message blocks its case.
const due = db.prepare(
  `SELECT m.* FROM messages m
   WHERE m.status IN ('pending', 'parked') AND m.next_attempt_at <= ?
     AND NOT EXISTS (SELECT 1 FROM messages e WHERE e.case_id = m.case_id AND e.id < m.id AND e.status != 'sent')
   ORDER BY m.id LIMIT 20`,
);

async function send(m) {
  const attempts = m.attempts + 1;
  try {
    const { result, redact } = await SEND[m.kind](m.case_id, JSON.parse(m.payload));
    db.prepare(
      "UPDATE messages SET status = 'sent', attempts = ?, result = ?, last_error = NULL, sent_at = ?, payload = COALESCE(?, payload) WHERE id = ?",
    ).run(attempts, result, now(), redact ? JSON.stringify({ ...redact, redacted: true }) : null, m.id);
    console.log(`Sent #${m.id} ${m.kind} ${m.case_id}: ${result}`);
  } catch (e) {
    // A mapping gap is fixed in BC, not here: park the message and keep asking until BC can resolve the code.
    const parked = e.code === 'MAPPING_MISSING';
    const status = parked ? 'parked' : !e.retryable || attempts >= MAX_ATTEMPTS ? 'dead' : 'pending';
    const next = new Date(Date.now() + (parked ? PARK_RETRY_MS : backoffSeconds(attempts) * 1000)).toISOString();
    db.prepare('UPDATE messages SET status = ?, attempts = ?, last_error = ?, next_attempt_at = ? WHERE id = ?')
      .run(status, attempts, e.message, next, m.id);
    if (m.status !== 'parked' || !parked) console.log(`${status.toUpperCase()} #${m.id} ${m.kind} ${m.case_id} (attempt ${attempts}): ${e.message}`);
  }
}

let dispatching = false;
async function dispatch() {
  if (dispatching) return;
  dispatching = true;
  try {
    for (const m of due.all(now())) await send(m);
  } finally {
    dispatching = false;
  }
}

// ---- 4. Master data: BC → ClinicBuddy ----

const syncState = { lastSyncAt: null, lastError: null, updated: 0 };

async function syncArticles() {
  try {
    const items = await bc('GET', `/cliniccommercial/items?sourceType=${SOURCE_TYPE}`);
    const rows = items.flatMap((i) => i.externalCodes.map((articleCode) => ({ articleCode, price: i.unitPrice, inStock: i.inventory })));
    const { updated } = await cb('PUT', '/api/articles', rows);
    Object.assign(syncState, { lastSyncAt: now(), lastError: null, updated });
  } catch (e) {
    syncState.lastError = e.message;
  }
  return syncState;
}

// ---- 5. Reconciliation: every ClinicBuddy case against its BC job ----

async function reconcile() {
  const cases = (await cb('GET', '/api/cases')).slice(0, 100);
  const rows = [];
  for (const c of cases) {
    const jobNo = linkOf('case', c.case_id);
    const open = db.prepare("SELECT status, last_error FROM messages WHERE case_id = ? AND status != 'sent' ORDER BY id LIMIT 1").get(c.case_id);
    const row = { caseId: c.case_id, jobNo, cbStatus: c.status, bcStatus: null, result: 'OK', details: [] };
    if (open) {
      row.result = open.status === 'pending' ? 'PENDING' : 'BLOCKED';
      if (open.last_error) row.details.push(open.status === 'parked' ? `${open.last_error} (waiting for Mapping Setup in BC)` : open.last_error);
    }
    if (jobNo) {
      const job = await bc('GET', `/job/jobs/${jobNo}`);
      row.bcStatus = job.status;
      const units = job.itemUsage.reduce((s, u) => s + u.quantity, 0);
      const payer = round(job.planningLines.filter((l) => l.lineType === 'reimbursement').reduce((s, l) => s + l.amount, 0));
      const fee = round(job.planningLines.filter((l) => l.lineType === 'co-payment').reduce((s, l) => s + l.amount, 0));
      const diffs = [];
      if (units !== c.totals.units) diffs.push(`units CB ${c.totals.units} / BC ${units}`);
      if (payer !== c.totals.payer) diffs.push(`payer CB ${c.totals.payer} / BC ${payer}`);
      if (fee !== c.totals.patientFee) diffs.push(`patient fee CB ${c.totals.patientFee} / BC ${fee}`);
      if (c.status === 'Closed' && job.status === 'Open') diffs.push('closed in CB, open in BC');
      if (diffs.length && row.result === 'OK') row.result = 'MISMATCH';
      row.details.push(...diffs);
    } else if (row.result === 'OK') {
      row.result = 'MISSING';
    }
    rows.push(row);
  }
  const summary = rows.reduce((s, r) => ({ ...s, [r.result]: (s[r.result] ?? 0) + 1 }), {});
  return { at: now(), summary, rows };
}

// ---- HTTP: dashboard and operations ----

const app = express();
app.use(express.json());
app.use(express.static(path.join(here, '..', 'public')));

const route = (handler) => async (req, res) => {
  try {
    res.json(await handler(req, res));
  } catch (e) {
    res.status(e.status ?? 500).json({ error: e.message });
  }
};

app.get('/api/health', (_req, res) => res.json({ status: 'UP', system: 'ClinicBuddy translator (thin adapter)' }));

// Status for the dashboard. Payloads are never returned: they may hold names and addresses.
app.get('/api/status', route(() => {
  const counts = Object.fromEntries(db.prepare('SELECT status, COUNT(*) AS n FROM messages GROUP BY status').all().map((r) => [r.status, r.n]));
  const cols = 'id, case_id AS caseId, kind, status, attempts, last_error AS lastError, result, created_at AS createdAt, sent_at AS sentAt';
  return {
    cursor: Number(state('cursor', 0)),
    poll: pollState,
    sync: syncState,
    counts,
    links: Object.fromEntries(db.prepare('SELECT entity, COUNT(*) AS n FROM links GROUP BY entity').all().map((r) => [r.entity, r.n])),
    parked: db.prepare(`SELECT ${cols} FROM messages WHERE status = 'parked' ORDER BY id`).all(),
    dead: db.prepare(`SELECT ${cols} FROM messages WHERE status = 'dead' ORDER BY id`).all(),
    recent: db.prepare(`SELECT ${cols} FROM messages ORDER BY id DESC LIMIT 30`).all(),
  };
}));

app.post('/api/messages/:id/retry', route((req) => {
  const r = db.prepare("UPDATE messages SET status = 'pending', attempts = 0, next_attempt_at = ? WHERE id = ? AND status = 'dead'").run(now(), Number(req.params.id));
  return { retried: Number(r.changes) };
}));

app.post('/api/messages/retry-dead', route(() => {
  const r = db.prepare("UPDATE messages SET status = 'pending', attempts = 0, next_attempt_at = ? WHERE status = 'dead'").run(now());
  return { retried: Number(r.changes) };
}));

app.post('/api/sync/articles', route(() => syncArticles()));
app.get('/api/reconciliation', route(() => reconcile()));

setInterval(poll, POLL_MS);
setInterval(dispatch, DISPATCH_MS);
setInterval(syncArticles, SYNC_MS);
poll();
syncArticles();

app.listen(PORT, () => console.log(`ClinicBuddy adapter on http://localhost:${PORT} (ClinicBuddy ${CB_URL}, gateway ${GATEWAY_URL})`));
