// Patient → Medical History (Nymbl mock-up, 30.11.2026, from two screenshots). Nymbl's intake questionnaire per
// patient: the conditions checklist, other conditions and medications, height/weight/shoe size/foot length, the
// referring physician, four main diagnosis codes, amputations, traumas, falls, therapy history and prior devices.
// Stored as one JSON document per patient, with a change log (Nymbl's Audit History button).
// Better than the screenshots: suggestions from the clinical record (conditions that match a checkbox, latest
// height and weight, amputation procedures, diagnosis codes used on the patient's prescriptions), and last visit
// and last delivery filled from the EMR instead of typed. Nothing goes to Business Central.
// View: clinical.read. Edit: patients.write and clinical.read (the CPO).
import { audit } from './audit.js';
import { can, requirePermission } from './auth.js';

export const CONDITIONS = [
  ['heart', 'Heart Problems', /heart|coronary|myocard|cardiac|atrial fibrillation/i],
  ['hypertension', 'Hypertension', /hypertension/i],
  ['vascular', 'Vascular Disease', /vascular|arterial|atheroscler/i],
  ['stroke', 'Stroke', /stroke|cerebrovascular/i],
  ['diabetes', 'Diabetes', /diabet/i],
  ['kidney', 'Kidney Disease', /kidney disease|disorder of kidney|renal (failure|disease|insufficiency)|nephropathy|renal transplant/i],
  ['osteoporosis', 'Osteoporosis', /osteoporosis/i],
  ['hepatitisAB', 'Hepatitis A or B', /hepatitis [ab]\b/i],
  ['hepatitisC', 'Hepatitis C', /hepatitis c\b/i],
  ['hiv', 'HIV Positive', /\bhiv\b|human immunodeficiency/i],
  ['rheumatoid', 'Rheumatoid Arthritis', /rheumatoid/i],
  ['obesity', 'Obesity', /obes|body mass index 3\d|body mass index [4-9]\d/i],
  ['osteoarthritis', 'Osteoarthritis', /osteoarthritis/i],
  ['pulmonary', 'Pulmonary Disease', /chronic obstructive|copd|emphysema|asthma|pulmonary fibrosis|chronic.*bronch/i],
  ['vision', 'Vision Problems', /retinopathy|cataract|glaucoma|blind|macular/i],
  ['parkinson', 'Parkinson Disease', /parkinson/i],
  ['alzheimer', 'Alzheimer Disease', /alzheimer|dementia/i],
  ['psychiatric', 'Psychiatric Problems', /depress|anxiety|schizo|bipolar|psychiatric/i],
  ['alcoholism', 'Alcoholism', /alcohol/i],
  ['mrsa', 'MRSA/STAPH Infection', /mrsa|staphyloc/i],
  ['latex', 'Latex Allergy', /latex/i],
];
const KEYS = new Set(CONDITIONS.map(([k]) => k));
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const ICD10 = /^[A-Z][0-9][0-9A-Z](\.[0-9A-Z]{1,4})?$/;
const TABLES = {
  amputations: ['date', 'cause', 'surgeon', 'notes'],
  traumas: ['date', 'cause', 'surgeon', 'notes'],
  falls: ['date', 'notes'],
  therapy: ['type', 'facility', 'therapist', 'startDate', 'endDate'],
};

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export const EMPTY_HISTORY = {
  conditions: [], otherConditions: '', medications: '',
  heightFt: null, heightIn: null, weightLb: null, shoeSize: '', footLength: '',
  referringPhysician: '', lastSurgeryDate: '',
  dx: ['', '', '', ''],
  amputations: [], traumas: [], falls: [], therapy: [],
  priorDevice: null, priorDeviceWhen: '', priorDeviceWhyStopped: '', additionalInfo: '',
};

/** Checks and cleans the form. Unknown fields are dropped. */
function clean(b) {
  const text = (v, label, max = 500) => {
    const s = typeof v === 'string' ? v.trim() : '';
    if (s.length > max) throw new HttpError(400, `${label} is too long (at most ${max} characters)`);
    return s;
  };
  const date = (v, label) => {
    const s = text(v, label, 10);
    if (s && !DATE.test(s)) throw new HttpError(400, `${label} must be a date (YYYY-MM-DD)`);
    return s;
  };
  const number = (v, label, min, max) => {
    if (v === null || v === undefined || v === '') return null;
    const n = Number(v);
    if (!Number.isFinite(n) || n < min || n > max) throw new HttpError(400, `${label} must be between ${min} and ${max}`);
    return n;
  };
  const conditions = Array.isArray(b.conditions) ? [...new Set(b.conditions.filter((k) => KEYS.has(k)))] : [];
  const dx = [0, 1, 2, 3].map((i) => {
    const code = text(b.dx?.[i], `Main DX Code ${i + 1}`, 8).toUpperCase();
    if (code && !ICD10.test(code)) throw new HttpError(400, `Main DX Code ${i + 1} (${code}) is not an ICD-10 code, like E11.9`);
    return code;
  });
  const tables = {};
  for (const [name, cols] of Object.entries(TABLES)) {
    const rows = Array.isArray(b[name]) ? b[name] : [];
    if (rows.length > 50) throw new HttpError(400, `Too many ${name}`);
    tables[name] = rows.map((r) => Object.fromEntries(cols.map((c) => [c,
      /date/i.test(c) ? date(r?.[c], `${name}: ${c}`) : text(r?.[c], `${name}: ${c}`, 300)])))
      .filter((r) => Object.values(r).some(Boolean));
  }
  const priorDevice = b.priorDevice === true || b.priorDevice === false ? b.priorDevice : null;
  return {
    conditions,
    otherConditions: text(b.otherConditions, 'Other conditions'),
    medications: text(b.medications, 'Medications'),
    heightFt: number(b.heightFt, 'Height (ft)', 1, 8),
    heightIn: number(b.heightIn, 'Height (in)', 0, 11.9),
    weightLb: number(b.weightLb, 'Weight (lb)', 1, 1000),
    shoeSize: text(b.shoeSize, 'Shoe size', 10),
    footLength: text(b.footLength, 'Foot length', 20),
    referringPhysician: text(b.referringPhysician, 'Referring physician', 120),
    lastSurgeryDate: date(b.lastSurgeryDate, 'Last surgery date'),
    dx,
    ...tables,
    priorDevice,
    priorDeviceWhen: priorDevice ? date(b.priorDeviceWhen, 'When') : '',
    priorDeviceWhyStopped: priorDevice ? text(b.priorDeviceWhyStopped, 'Why no longer using the device') : '',
    additionalInfo: text(b.additionalInfo, 'Additional info', 2000),
  };
}

export function registerMedicalHistoryRoutes(app, db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS patient_medical_history (
      patient_id TEXT PRIMARY KEY, data TEXT NOT NULL, updated_at TEXT NOT NULL, updated_by TEXT
    );
    CREATE TABLE IF NOT EXISTS patient_medical_history_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT, patient_id TEXT NOT NULL, at TEXT NOT NULL, actor TEXT, changed TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_pmh_log ON patient_medical_history_log(patient_id, id);
  `);

  const route = (handler) => (req, res) => {
    try {
      res.json(handler(req, res));
    } catch (e) {
      if (!(e instanceof HttpError)) console.error(e);
      res.status(e.status ?? 500).json({ error: e.message });
    }
  };

  const read = (req) => {
    const id = req.params.id;
    const row = db.prepare('SELECT * FROM patient_medical_history WHERE patient_id = ?').get(id);
    const records = db.prepare('SELECT DISTINCT DESCRIPTION AS d FROM conditions WHERE PATIENT = ? AND (STOP IS NULL OR STOP = \'\')').all(id).map((r) => r.d);
    const obs = (code) => db.prepare('SELECT VALUE AS v, DATE AS date FROM observations WHERE PATIENT = ? AND CODE = ? ORDER BY DATE DESC LIMIT 1').get(id, code);
    const h = obs('8302-2'), w = obs('29463-7');
    const inches = h ? Number(h.v) / 2.54 : null;
    return {
      form: row ? { ...EMPTY_HISTORY, ...JSON.parse(row.data) } : EMPTY_HISTORY,
      updatedAt: row?.updated_at ?? null,
      updatedBy: row?.updated_by ?? null,
      conditionList: CONDITIONS.map(([key, label]) => ({ key, label })),
      record: {
        // Checkboxes the clinical record suggests, with the record's wording.
        conditions: CONDITIONS.flatMap(([key, , re]) => {
          const found = records.filter((d) => re.test(d));
          return found.length ? [{ key, found }] : [];
        }),
        height: inches ? { ft: Math.floor(Math.round(inches) / 12), in: Math.round(inches) % 12, date: h.date } : null,
        weight: w ? { lb: Math.round(Number(w.v) * 2.20462), date: w.date } : null,
        amputations: db.prepare("SELECT START AS date, DESCRIPTION AS description FROM procedures WHERE PATIENT = ? AND DESCRIPTION LIKE '%amputation%' ORDER BY START DESC").all(id),
        dxUsed: db.prepare(
          "SELECT DISTINCT diagnosis_code AS code, diagnosis AS description FROM orders WHERE patient_id = ? AND tenant_id = ? AND diagnosis_code IS NOT NULL AND diagnosis_code <> ''",
        ).all(id, req.user.tenantId).map((x) => ({ ...x, icd10: ICD10.test(x.code) })),
        lastVisit: db.prepare('SELECT MAX(START) AS d FROM encounters WHERE PATIENT = ?').get(id)?.d ?? null,
        lastDelivery: db.prepare(
          "SELECT MAX(e.at) AS d FROM order_events e JOIN orders o ON o.id = e.order_id WHERE o.patient_id = ? AND o.tenant_id = ? AND e.type = 'status' AND e.status = 'delivered'",
        ).get(id, req.user.tenantId)?.d ?? null,
      },
      log: db.prepare('SELECT at, actor, changed FROM patient_medical_history_log WHERE patient_id = ? ORDER BY id DESC LIMIT 50')
        .all(id).map((l) => ({ ...l, changed: JSON.parse(l.changed) })),
    };
  };

  app.get('/api/patients/:id/medical-history', requirePermission('clinical.read'), route((req) => read(req)));

  app.post('/api/patients/:id/medical-history', requirePermission('patients.write'), route((req, res) => {
    if (!can(req, 'clinical.read')) throw new HttpError(403, 'Your role does not allow this (needs clinical.read)');
    const form = clean(req.body ?? {});
    const row = db.prepare('SELECT data FROM patient_medical_history WHERE patient_id = ?').get(req.params.id);
    const before = row ? { ...EMPTY_HISTORY, ...JSON.parse(row.data) } : EMPTY_HISTORY;
    const changed = Object.keys(form).filter((k) => JSON.stringify(form[k]) !== JSON.stringify(before[k]));
    audit(res, { resourceType: 'Patient/medical-history', action: 'update' });
    if (!changed.length) return read(req);
    const ts = new Date().toISOString();
    const who = req.user.name ?? req.user.email;
    db.prepare(
      `INSERT INTO patient_medical_history (patient_id, data, updated_at, updated_by) VALUES (?, ?, ?, ?)
       ON CONFLICT(patient_id) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at, updated_by = excluded.updated_by`,
    ).run(req.params.id, JSON.stringify(form), ts, who);
    db.prepare('INSERT INTO patient_medical_history_log (patient_id, at, actor, changed) VALUES (?, ?, ?, ?)')
      .run(req.params.id, ts, who, JSON.stringify(changed));
    return read(req);
  }));
}
