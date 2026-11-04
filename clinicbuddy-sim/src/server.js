// A simulated ClinicBuddy: the Scandinavian EMR, as a stand-in for the real one in the ClinicBuddy → BC experiment.
// What the real ClinicBuddy offers for integration is not known yet (HLA open question 2). This simulation assumes
// the friendliest realistic case: an authenticated, ordered event feed (GET /api/events?after=N) plus read APIs.
//
// It knows nothing about Business Central. Its data model is its own: patient ids, article codes, payer codes,
// clinic codes, a personnummer on every patient and clinical free text on cases.
import express from 'express';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { openDb, CLINICS, PAYERS } from './db.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT ?? 4500);
// The key an integration client (the adapter) uses for the event feed and the article sync.
const API_KEY = process.env.CB_API_KEY ?? 'cb-dev-key';

fs.mkdirSync(path.join(here, '..', 'data'), { recursive: true });
const db = openDb();

const now = () => new Date().toISOString();
const round = (n) => Math.round(n * 100) / 100;

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function nextId(name, prefix, start) {
  const row = db.prepare('SELECT value FROM counters WHERE name = ?').get(name);
  const value = (row?.value ?? start) + 1;
  db.prepare('INSERT OR REPLACE INTO counters (name, value) VALUES (?, ?)').run(name, value);
  return `${prefix}${value}`;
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

/** Every change writes an event in the same transaction, so the feed never misses or invents a change. */
const emit = (type, entityId, data) =>
  db.prepare('INSERT INTO events (type, entity_id, occurred_at, data) VALUES (?, ?, ?, ?)')
    .run(type, entityId, now(), JSON.stringify(data));

const getCase = (id) => {
  const c = db.prepare('SELECT * FROM cases WHERE case_id = ?').get(id);
  if (!c) throw new HttpError(404, `Case ${id} does not exist`);
  return c;
};
const openCase = (id) => {
  const c = getCase(id);
  if (c.status !== 'Open') throw new HttpError(409, `Case ${id} is ${c.status}`);
  return c;
};

function caseDetail(id) {
  const c = getCase(id);
  const deliveries = db.prepare(
    `SELECT d.*, a.name AS article_name FROM deliveries d JOIN articles a ON a.article_code = d.article_code
     WHERE case_id = ? ORDER BY delivered_at, delivery_id`,
  ).all(id);
  const charges = db.prepare('SELECT * FROM charges WHERE case_id = ? ORDER BY created_at, charge_id').all(id);
  return {
    ...c,
    deliveries,
    charges,
    totals: {
      units: deliveries.reduce((s, d) => s + d.qty, 0),
      payer: round(charges.filter((x) => x.kind === 'payer').reduce((s, x) => s + x.amount, 0)),
      patientFee: round(charges.filter((x) => x.kind === 'patient_fee').reduce((s, x) => s + x.amount, 0)),
    },
  };
}

// ---- Operations (what clinic staff do in ClinicBuddy) ----

function openNewCase({ patientId, clinic, description }) {
  if (!db.prepare('SELECT 1 FROM patients WHERE patient_id = ?').get(patientId ?? '')) {
    throw new HttpError(400, `Patient ${patientId} does not exist`);
  }
  if (!CLINICS[clinic]) throw new HttpError(400, `Unknown clinic ${clinic}`);
  return transaction(() => {
    const caseId = nextId('case', 'A-', 5000);
    db.prepare("INSERT INTO cases (case_id, patient_id, clinic, description, status, opened_at) VALUES (?, ?, ?, ?, 'Open', ?)")
      .run(caseId, patientId, clinic, description ?? null, now());
    emit('case.opened', caseId, { caseId, patientId, clinic, description: description ?? null });
    return caseDetail(caseId);
  });
}

function registerDelivery(caseId, { articleCode, qty = 1, serialNo }) {
  openCase(caseId);
  const article = db.prepare('SELECT * FROM articles WHERE article_code = ?').get(articleCode ?? '');
  if (!article) throw new HttpError(400, `Unknown article ${articleCode}`);
  if (!Number.isInteger(qty) || qty < 1) throw new HttpError(400, 'qty must be a positive integer');
  if (article.serial && (qty !== 1 || !serialNo)) throw new HttpError(400, `${articleCode} is serial-tracked: one unit with a serial number`);
  return transaction(() => {
    const deliveryId = nextId('delivery', 'L-', 8000);
    db.prepare('INSERT INTO deliveries VALUES (?, ?, ?, ?, ?, ?)').run(deliveryId, caseId, articleCode, qty, serialNo ?? null, now());
    emit('delivery.registered', deliveryId, { deliveryId, caseId, articleCode, qty, serialNo: serialNo ?? null });
    return caseDetail(caseId);
  });
}

function addCharge(caseId, { kind, payerCode, amount }) {
  openCase(caseId);
  if (!['payer', 'patient_fee'].includes(kind)) throw new HttpError(400, "kind must be 'payer' or 'patient_fee'");
  if (kind === 'payer' && !PAYERS[payerCode]) throw new HttpError(400, `Unknown payer ${payerCode}`);
  if (!(amount > 0)) throw new HttpError(400, 'A positive amount is required');
  return transaction(() => {
    const chargeId = nextId('charge', 'D-', 3000);
    db.prepare('INSERT INTO charges VALUES (?, ?, ?, ?, ?, ?)').run(chargeId, caseId, kind, kind === 'payer' ? payerCode : null, round(amount), now());
    emit('charge.added', chargeId, { chargeId, caseId, kind, payerCode: kind === 'payer' ? payerCode : null, amount: round(amount) });
    return caseDetail(caseId);
  });
}

function closeCase(caseId) {
  openCase(caseId);
  return transaction(() => {
    db.prepare("UPDATE cases SET status = 'Closed', closed_at = ? WHERE case_id = ?").run(now(), caseId);
    emit('case.closed', caseId, { caseId });
    return caseDetail(caseId);
  });
}

const pick = (list) => list[Math.floor(Math.random() * list.length)];
const CLINIC_OF_CITY = { Stockholm: 'STO-01', Göteborg: 'GBG-01', Oslo: 'OSL-01' };
const PAYER_OF_CLINIC = { 'STO-01': 'REG-STHLM', 'GBG-01': 'REG-VGR', 'OSL-01': 'HELFO' };
const SCENARIOS = [
  { description: 'Transtibial amputation, ny hylsa och fot', articles: ['CB-UB-301', 'CB-LIN-10', 'CB-FOT-55'] },
  { description: 'Droppfot efter stroke, ortos', articles: ['CB-AFO-12'] },
  { description: 'Diabetisk fot, inlägg', articles: ['CB-INL-01', 'CB-INL-01'] },
  { description: 'Transfemoral amputation, knäbyte', articles: ['CB-KNA-90', 'CB-LIN-10'] },
  { description: 'Fotledsinstabilitet, prefabricerad ortos', articles: ['CB-AFO-02'] },
];

/** One whole patient visit: open a case, deliver devices, add the payer and patient shares, close it. */
function simulateCase({ unmapped = false } = {}) {
  const patient = pick(db.prepare('SELECT * FROM patients').all());
  const clinic = CLINIC_OF_CITY[patient.city];
  const scenario = pick(SCENARIOS);
  const { case_id: caseId } = openNewCase({ patientId: patient.patient_id, clinic, description: scenario.description });
  const articles = unmapped ? [...scenario.articles, 'CB-KOM-20'] : scenario.articles;
  let total = 0;
  for (const code of articles) {
    const a = db.prepare('SELECT * FROM articles WHERE article_code = ?').get(code);
    const qty = a.serial ? 1 : 1 + Math.floor(Math.random() * 2);
    registerDelivery(caseId, { articleCode: code, qty, serialNo: a.serial ? `SN${Date.now().toString(36).toUpperCase()}${Math.floor(Math.random() * 1000)}` : undefined });
    total += a.price * qty;
  }
  // The region pays most of it; the patient pays a fixed fee (patientavgift).
  const fee = patient.country === 'NO' ? 400 : 300;
  addCharge(caseId, { kind: 'payer', payerCode: PAYER_OF_CLINIC[clinic], amount: Math.max(total - fee, 0) });
  addCharge(caseId, { kind: 'patient_fee', amount: fee });
  return closeCase(caseId);
}

// ---- HTTP ----

const app = express();
app.use(express.json());
app.use(express.static(path.join(here, '..', 'public')));

const route = (handler) => async (req, res) => {
  try {
    const result = await handler(req, res);
    res.status(req.method === 'POST' ? 201 : 200).json(result);
  } catch (e) {
    if (!(e instanceof HttpError)) console.error(e);
    res.status(e.status ?? 500).json({ error: e.message });
  }
};

/** Integration endpoints need the API key, like a vendor-issued integration credential. */
const integrationOnly = (req, res, next) => {
  if (req.get('x-api-key') === API_KEY) return next();
  res.status(401).json({ error: 'Missing or invalid x-api-key' });
};

app.get('/api/health', (_req, res) => res.json({ status: 'UP', system: 'ClinicBuddy (simulated)' }));
app.get('/api/reference', (_req, res) => res.json({ clinics: CLINICS, payers: PAYERS }));

app.get('/api/patients', route(() => db.prepare('SELECT * FROM patients ORDER BY patient_id').all()));
app.get('/api/patients/:id', route((req) => {
  const p = db.prepare('SELECT * FROM patients WHERE patient_id = ?').get(req.params.id);
  if (!p) throw new HttpError(404, `Patient ${req.params.id} does not exist`);
  return p;
}));

app.get('/api/articles', route(() => db.prepare('SELECT * FROM articles ORDER BY article_code').all()));

// Master data from BC (sent by the adapter): price and stock per ClinicBuddy article.
app.put('/api/articles', integrationOnly, route((req) => {
  const rows = Array.isArray(req.body) ? req.body : [];
  const update = db.prepare('UPDATE articles SET price = ?, in_stock = ?, synced_at = ? WHERE article_code = ?');
  let updated = 0;
  transaction(() => {
    for (const r of rows) updated += Number(update.run(r.price, r.inStock ?? null, now(), r.articleCode).changes);
  });
  return { updated };
}));

app.get('/api/cases', route(() =>
  db.prepare('SELECT case_id FROM cases ORDER BY opened_at DESC, case_id DESC').all().map((c) => caseDetail(c.case_id))));
app.get('/api/cases/:id', route((req) => caseDetail(req.params.id)));
app.post('/api/cases', route((req) => openNewCase(req.body ?? {})));
app.post('/api/cases/:id/deliveries', route((req) => registerDelivery(req.params.id, req.body ?? {})));
app.post('/api/cases/:id/charges', route((req) => addCharge(req.params.id, req.body ?? {})));
app.post('/api/cases/:id/close', route((req) => closeCase(req.params.id)));

app.post('/api/simulate', route((req) => {
  const count = Math.min(Math.max(Number(req.body?.count ?? 1), 1), 50);
  const cases = [];
  for (let i = 0; i < count; i++) cases.push(simulateCase({ unmapped: Boolean(req.body?.unmapped) }).case_id);
  return { cases };
}));

// The event feed: everything after a sequence number, oldest first.
app.get('/api/events', integrationOnly, route((req) => {
  const after = Number(req.query.after ?? 0);
  const limit = Math.min(Number(req.query.limit ?? 100), 500);
  const events = db.prepare('SELECT * FROM events WHERE seq > ? ORDER BY seq LIMIT ?').all(after, limit)
    .map((e) => ({ seq: e.seq, type: e.type, entityId: e.entity_id, occurredAt: e.occurred_at, data: JSON.parse(e.data) }));
  return { events, last: events.at(-1)?.seq ?? after };
}));

app.listen(PORT, () => console.log(`ClinicBuddy (simulated) on http://localhost:${PORT}`));
