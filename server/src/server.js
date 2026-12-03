// A regional EMR API. One instance runs per region (node src/server.js --region us|eu|au), with its own
// database, and serves only the clinics whose data lives there. Requests come through the control plane's
// edge with a token; every query is limited to the user's clinic (tenant), and access to patient data is
// checked against the user's role and written to the audit log.
import express from 'express';
import cors from 'cors';
import { openDb } from './db.js';
import { CLOSED_STATUSES, migrate } from './schema.js';
import { registerOrderRoutes } from './orders.js';
import { createIntegration } from './integration.js';
import { registerFhirRoutes } from './fhir.js';
import { MARITAL, maskId, registerPatientRoutes } from './patients.js';
import { registerLmnRoutes } from './lmn.js';
import { registerAppointmentRoutes } from './appointments.js';
import { registerClaimRoutes } from './claims.js';
import { registerPurchasingRoutes } from './purchasing.js';
import { registerCrmRoutes } from './crm.js';
import { registerFormRoutes } from './forms.js';
import { registerHcpcsRoutes } from './hcpcs.js';
import { registerPatientOverviewRoutes } from './patient-overview.js';
import { registerMedicalHistoryRoutes } from './medical-history.js';
import { registerReportRoutes } from './reports.js';
import { registerMaintenanceRoutes } from './maintenance.js';
import { registerDemoRoutes } from './demo.js';
import { TENANTS } from '../../shared/config.js';
import { audit, auditMiddleware } from './audit.js';
import { authenticate, requirePermission, startJwks } from './auth.js';
import { OP_CODES, cleanName, tagFor } from './op.js';
import { PORT, REGION, REGION_ID, REGION_TENANTS } from './region.js';

const db = openDb(REGION_ID);
migrate(db);

const num = (s) => (s === '' || s == null ? null : Number(s));

function age(birth, until) {
  const b = new Date(birth);
  const u = until ? new Date(until) : new Date();
  let a = u.getFullYear() - b.getFullYear();
  if (u.getMonth() < b.getMonth() || (u.getMonth() === b.getMonth() && u.getDate() < b.getDate())) a--;
  return a;
}

function tagsByPatient(ids) {
  const map = new Map(ids.map((id) => [id, new Set()]));
  const codes = OP_CODES.map(() => '?').join(',');
  const rows = db.prepare(
    `SELECT PATIENT, CODE FROM conditions WHERE CODE IN (${codes})
     UNION SELECT PATIENT, CODE FROM procedures WHERE CODE IN (${codes})`,
  ).all(...OP_CODES, ...OP_CODES);
  for (const r of rows) map.get(r.PATIENT)?.add(tagFor(r.CODE));
  return map;
}

const tenantName = (id) => TENANTS.find((t) => t.id === id)?.name ?? id;

// `p` is a patients row joined with its patient_details row (see PATIENT_SELECT).
function patientSummary(p, tags) {
  return {
    id: p.Id,
    patientNo: p.patient_no ?? null,
    mrn: p.Id.slice(0, 8).toUpperCase(),
    firstName: cleanName(p.FIRST),
    lastName: cleanName(p.LAST),
    preferredName: p.preferred_name || null,
    birthDate: p.BIRTHDATE,
    deathDate: p.DEATHDATE || null,
    age: age(p.BIRTHDATE, p.DEATHDATE || null),
    gender: p.GENDER,
    city: p.CITY,
    state: p.STATE,
    phone: p.phone_cell || p.phone_home || p.phone_work || null,
    primaryBranch: tenantName(p.primary_branch || p.TENANT),
    primaryPractitioner: p.primary_practitioner || null,
    status: p.status ?? (p.DEATHDATE ? 'inactive' : 'active'),
    tags: [...(tags ?? [])],
    encounterCount: p.encounterCount,
    lastVisit: p.lastVisit,
  };
}

const PATIENT_SELECT = `SELECT p.*, d.*, COUNT(e.Id) AS encounterCount, MAX(e.START) AS lastVisit
  FROM patients p
  LEFT JOIN patient_details d ON d.patient_id = p.Id
  LEFT JOIN encounters e ON e.PATIENT = p.Id`;

const app = express();
app.use(cors());
app.use(express.json({ type: ['application/json', 'application/fhir+json'] }));

app.get('/api/health', (_req, res) =>
  res.json({ status: 'UP', region: REGION_ID, tenants: REGION_TENANTS.map((t) => t.id) }));

// Unauthenticated: BC's webhook (checked by the gateway) and FHIR's CapabilityStatement.
const integration = createIntegration(db);
integration.registerWebhook(app);
const fhir = registerFhirRoutes(app, db);

app.use(['/api', '/fhir'], authenticate, auditMiddleware(db));

app.get('/api/stats', (req, res) => {
  const t = req.user.tenantId;
  const ids = db.prepare('SELECT Id FROM patients WHERE TENANT = ?').all(t).map((r) => r.Id);
  const tags = tagsByPatient(ids);
  const enc = db.prepare(
    `SELECT COUNT(*) AS n, ROUND(SUM(e.TOTAL_CLAIM_COST), 2) AS billed, ROUND(SUM(e.PAYER_COVERAGE), 2) AS paid
     FROM encounters e JOIN patients p ON p.Id = e.PATIENT WHERE p.TENANT = ?`,
  ).get(t);
  res.json({
    patients: ids.length,
    opPatients: [...tags.values()].filter((s) => s.size).length,
    encounters: enc.n,
    totalBilled: enc.billed ?? 0,
    insurancePaid: enc.paid ?? 0,
    openOrders: db.prepare(
      `SELECT COUNT(*) AS n FROM orders WHERE tenant_id = ? AND status NOT IN (${CLOSED_STATUSES.map(() => '?').join(',')})`,
    ).get(t, ...CLOSED_STATUSES).n,
  });
});

// UC-02 Find patient: the patient list (Nymbl's "All Patients"). Search by name, patient no., MRN or phone;
// filter by status and primary practitioner. Only the user's clinic.
app.get('/api/patients', requirePermission('patients.read'), (req, res) => {
  const q = (req.query.q ?? '').toString().trim();
  const status = (req.query.status ?? 'active').toString();
  const practitioner = (req.query.practitioner ?? '').toString();
  const search = `%${q}%`;
  const digits = q.replace(/\D/g, '');
  // Top search bar (Nymbl mock-up): also a date of birth (MMDDYYYY, MM/DD/YYYY or YYYY-MM-DD) or a full SSN.
  const mdy = q.match(/^(\d{2})[/-]?(\d{2})[/-]?(\d{4})$/);
  const dob = mdy ? `${mdy[3]}-${mdy[1]}-${mdy[2]}` : /^\d{4}-\d{2}-\d{2}$/.test(q) ? q : '';
  const ssn = /^\d{3}-?\d{2}-?\d{4}$/.test(q) ? digits : '';
  // An SSN never goes into the audit log in clear: only that an SSN search happened.
  audit(res, { resourceType: 'Patient', action: 'search', resourceId: q ? (ssn ? 'q=[SSN]' : `q=${q}`) : null });
  const where = ['p.TENANT = ?', `(p.FIRST LIKE ? OR p.LAST LIKE ? OR (p.FIRST || ' ' || p.LAST) LIKE ? OR (p.LAST || ', ' || p.FIRST) LIKE ?
    OR p.Id LIKE ? OR CAST(d.patient_no AS TEXT) = ? OR d.preferred_name LIKE ?
    OR (? <> '' AND p.BIRTHDATE = ?)
    OR (? <> '' AND replace(p.SSN, '-', '') = ?)
    OR (? <> '' AND (replace(replace(replace(replace(d.phone_cell, '-', ''), ' ', ''), '(', ''), ')', '') LIKE ?
                  OR replace(replace(replace(replace(d.phone_home, '-', ''), ' ', ''), '(', ''), ')', '') LIKE ?)))`];
  const args = [req.user.tenantId, search, search, search, search, search, q, search, dob, dob, ssn, ssn,
    digits, `%${digits}%`, `%${digits}%`];
  if (status !== 'all') {
    where.push("COALESCE(d.status, CASE WHEN p.DEATHDATE <> '' THEN 'inactive' ELSE 'active' END) = ?");
    args.push(status);
  }
  if (practitioner) {
    where.push(practitioner === 'none' ? 'd.primary_practitioner IS NULL' : 'd.primary_practitioner = ?');
    if (practitioner !== 'none') args.push(practitioner);
  }
  const rows = db.prepare(`${PATIENT_SELECT} WHERE ${where.join(' AND ')} GROUP BY p.Id ORDER BY d.patient_no DESC`).all(...args);
  const tags = tagsByPatient(rows.map((r) => r.Id));
  let list = rows.map((p) => patientSummary(p, tags.get(p.Id)));
  if (req.query.op === 'true') list = list.filter((p) => p.tags.length);
  res.json(list);
});

// Registering a new patient (POST /api/patients) and the form's reference data.
registerPatientRoutes(app, db);

// Everything under /api/patients/:id: the patient must belong to the user's clinic. A patient of another
// clinic gets the same 404 as one that does not exist, so ids cannot be probed.
app.use('/api/patients/:id', (req, res, next) => {
  const sub = req.path.split('/')[1] || 'demographics';
  audit(res, { resourceType: `Patient/${sub}`, resourceId: req.params.id, patientId: req.params.id });
  if (!db.prepare('SELECT 1 FROM patients WHERE Id = ? AND TENANT = ?').get(req.params.id, req.user.tenantId)) {
    return res.status(404).json({ error: 'Patient not found' });
  }
  next();
});

app.get('/api/patients/:id', requirePermission('patients.read'), (req, res) => {
  const p = db.prepare(`${PATIENT_SELECT} WHERE p.Id = ? GROUP BY p.Id`).get(req.params.id);
  const insurance = db.prepare(
    `SELECT pay.NAME AS name FROM encounters e JOIN payers pay ON pay.Id = e.PAYER
     WHERE e.PATIENT = ? ORDER BY e.START DESC LIMIT 1`,
  ).get(p.Id);
  const street = [p.ADDRESS, p.address2].filter(Boolean).join(', ');
  res.json({
    ...patientSummary(p, tagsByPatient([p.Id]).get(p.Id)),
    middleName: cleanName(p.MIDDLE) || null,
    address: [street, p.CITY, `${p.STATE} ${p.ZIP}`.trim(), p.country].filter(Boolean).join(', '),
    maritalStatus: MARITAL[p.MARITAL] ?? (p.MARITAL || null),
    ssn: maskId(p.SSN),
    employment: p.employment || null,
    phones: { cell: p.phone_cell || null, home: p.phone_home || null, work: p.phone_work || null },
    email: p.email || null,
    hospitalId: p.hospital_id || null,
    race: p.RACE,
    ethnicity: p.ETHNICITY,
    insurance: insurance?.name ?? 'Self-pay',
  });
});

app.get('/api/patients/:id/encounters', requirePermission('patients.read'), (req, res) => {
  res.json(db.prepare(
    `SELECT e.Id AS id, e.START AS start, e.STOP AS stop, e.ENCOUNTERCLASS AS class, e.DESCRIPTION AS description,
            e.REASONDESCRIPTION AS reason, o.NAME AS organization, pr.NAME AS provider
     FROM encounters e
     LEFT JOIN organizations o ON o.Id = e.ORGANIZATION
     LEFT JOIN providers pr ON pr.Id = e.PROVIDER
     WHERE e.PATIENT = ? ORDER BY e.START DESC`,
  ).all(req.params.id));
});

app.get('/api/patients/:id/conditions', requirePermission('clinical.read'), (req, res) => {
  const rows = db.prepare(
    `SELECT START AS onset, STOP AS resolved, CODE AS code, DESCRIPTION AS description
     FROM conditions WHERE PATIENT = ? ORDER BY START DESC`,
  ).all(req.params.id);
  res.json(rows.map((r) => ({ ...r, resolved: r.resolved || null, active: !r.resolved, tag: tagFor(r.code) ?? null })));
});

app.get('/api/patients/:id/procedures', requirePermission('clinical.read'), (req, res) => {
  const rows = db.prepare(
    `SELECT START AS date, CODE AS code, DESCRIPTION AS description, BASE_COST AS cost, REASONDESCRIPTION AS reason
     FROM procedures WHERE PATIENT = ? ORDER BY START DESC`,
  ).all(req.params.id);
  res.json(rows.map((r) => ({ ...r, cost: num(r.cost), tag: tagFor(r.code) ?? null })));
});

app.get('/api/patients/:id/observations', requirePermission('clinical.read'), (req, res) => {
  const category = req.query.category?.toString();
  const rows = db.prepare(
    `SELECT DATE AS date, CATEGORY AS category, CODE AS code, DESCRIPTION AS description, VALUE AS value, UNITS AS units
     FROM observations WHERE PATIENT = ? ${category ? 'AND CATEGORY = ?' : ''} ORDER BY DATE DESC LIMIT 1000`,
  ).all(...[req.params.id, category].filter(Boolean));
  res.json(rows);
});

app.get('/api/patients/:id/billing', requirePermission('billing.read'), (req, res) => {
  const rows = db.prepare(
    `SELECT e.Id AS encounterId, e.START AS date, e.DESCRIPTION AS description,
            e.TOTAL_CLAIM_COST AS billed, e.PAYER_COVERAGE AS insurancePaid, pay.NAME AS payer
     FROM encounters e LEFT JOIN payers pay ON pay.Id = e.PAYER
     WHERE e.PATIENT = ? ORDER BY e.START DESC`,
  ).all(req.params.id);
  const lines = rows.map((r) => {
    const billed = num(r.billed) ?? 0;
    const insurancePaid = num(r.insurancePaid) ?? 0;
    return { ...r, billed, insurancePaid, patientResponsibility: +(billed - insurancePaid).toFixed(2) };
  });
  const sum = (k) => +lines.reduce((s, l) => s + l[k], 0).toFixed(2);
  res.json({
    totals: { billed: sum('billed'), insurancePaid: sum('insurancePaid'), patientResponsibility: sum('patientResponsibility') },
    lines,
  });
});

registerOrderRoutes(app, db, integration);
registerPatientOverviewRoutes(app, db);
registerMedicalHistoryRoutes(app, db);
registerLmnRoutes(app, db);
registerAppointmentRoutes(app, db);
registerClaimRoutes(app, db, integration);
registerPurchasingRoutes(app, db);
registerCrmRoutes(app, db);
registerFormRoutes(app, db);
registerHcpcsRoutes(app, db);
registerReportRoutes(app, db);
registerMaintenanceRoutes(app, db);
registerDemoRoutes(app, db);
integration.registerRoutes(app);
fhir.registerAuthenticated(app);

// Who has accessed patient data in this clinic. Shows the MRN, not the name: the admin role has no PHI access.
app.get('/api/audit', requirePermission('audit.read'), (req, res) => {
  const { patient, user, outcome } = req.query;
  const where = ['tenant_id = ?'];
  const params = [req.user.tenantId];
  if (patient) { where.push('patient_id LIKE ?'); params.push(`${String(patient).toLowerCase()}%`); }
  if (user) { where.push('user_email LIKE ?'); params.push(`%${user}%`); }
  if (outcome) { where.push('outcome = ?'); params.push(String(outcome)); }
  const rows = db.prepare(
    `SELECT id, at, user_email AS userEmail, roles, action, resource_type AS resourceType, resource_id AS resourceId,
            patient_id AS patientId, method, path, status, outcome, ip, request_id AS requestId
     FROM audit_log WHERE ${where.join(' AND ')} ORDER BY id DESC LIMIT 300`,
  ).all(...params);
  res.json(rows.map((r) => ({
    ...r,
    patientMrn: r.patientId?.slice(0, 8).toUpperCase() ?? null,
    patientId: undefined,
    resourceId: r.resourceId && r.resourceId === r.patientId ? null : r.resourceId,
  })));
});

app.listen(PORT, () => {
  console.log(`emblaEMR API, ${REGION.name} region, on http://localhost:${PORT}`);
  console.log(`  clinics: ${REGION_TENANTS.map((t) => t.name).join(', ')}`);
  startJwks();
  integration.start();
});
