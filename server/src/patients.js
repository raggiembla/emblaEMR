// Registering a new patient (front desk or CPO). The Synthea tables are the patient record, so a new patient is
// written into the same tables: a row in `patients`, a registration visit in `encounters` that carries the
// insurance (the rest of the app reads the payer from the latest visit), and optionally the referral diagnosis
// in `conditions` or `procedures`, so the patient shows up as an O&P patient and the order form can use it.
import { randomUUID } from 'node:crypto';
import { audit } from './audit.js';
import { requirePermission } from './auth.js';

// Referral reasons the front desk can pick from the referral letter. SNOMED codes the O&P filter knows (op.js).
export const REFERRAL_REASONS = [
  { code: '161622006', description: 'History of lower limb amputation (situation)', table: 'conditions' },
  { code: '203646004', description: 'Adolescent idiopathic scoliosis (disorder)', table: 'conditions' },
  { code: '737617004', description: 'Referral to prosthetic service (procedure)', table: 'procedures' },
];

const GENDERS = ['F', 'M'];
const DATE = /^\d{4}-\d{2}-\d{2}$/;

class ValidationError extends Error {}

function text(body, key, { required = false, max = 100 } = {}) {
  const v = typeof body[key] === 'string' ? body[key].trim() : '';
  if (required && !v) throw new ValidationError(`${key} is required`);
  if (v.length > max) throw new ValidationError(`${key} is too long (max ${max} characters)`);
  return v;
}

export function registerPatientRoutes(app, db) {
  const columnsOf = (table) => new Set(db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name));
  const cols = { patients: columnsOf('patients'), encounters: columnsOf('encounters'),
    conditions: columnsOf('conditions'), procedures: columnsOf('procedures') };

  /** Inserts the keys of `row` that the (Synthea-shaped) table has; every other column gets ''. */
  function insert(table, row) {
    const names = [...cols[table]];
    const values = names.map((n) => (row[n] == null ? '' : String(row[n])));
    db.prepare(`INSERT INTO ${table} (${names.map((n) => `"${n}"`).join(', ')}) VALUES (${names.map(() => '?').join(', ')})`)
      .run(...values);
  }

  // Reference data for the registration form. Contains no patient data.
  app.get('/api/registration/options', requirePermission('patients.write'), (_req, res) => {
    res.json({
      payers: db.prepare('SELECT NAME AS name FROM payers ORDER BY NAME = \'NO_INSURANCE\', NAME').all().map((r) => r.name),
      referralReasons: REFERRAL_REASONS.map(({ code, description }) => ({ code, description })),
      genders: GENDERS,
    });
  });

  // Marked for the audit log before the permission check, so a refused attempt is logged too.
  const markCreate = (_req, res, next) => {
    audit(res, { action: 'create', resourceType: 'Patient' });
    next();
  };

  app.post('/api/patients', markCreate, requirePermission('patients.write'), (req, res) => {
    const id = randomUUID();
    let p;
    try {
      const b = req.body ?? {};
      p = {
        firstName: text(b, 'firstName', { required: true, max: 60 }),
        lastName: text(b, 'lastName', { required: true, max: 60 }),
        birthDate: text(b, 'birthDate', { required: true, max: 10 }),
        gender: text(b, 'gender', { required: true, max: 1 }),
        address: text(b, 'address'),
        city: text(b, 'city', { max: 60 }),
        state: text(b, 'state', { max: 30 }),
        zip: text(b, 'zip', { max: 12 }),
        payer: text(b, 'payer', { max: 60 }) || 'NO_INSURANCE',
        referralCode: text(b, 'referralCode', { max: 20 }),
      };
      if (!DATE.test(p.birthDate) || Number.isNaN(Date.parse(p.birthDate))) throw new ValidationError('birthDate must be YYYY-MM-DD');
      if (new Date(p.birthDate) > new Date()) throw new ValidationError('birthDate is in the future');
      if (new Date(p.birthDate).getFullYear() < 1900) throw new ValidationError('birthDate is before 1900');
      if (!GENDERS.includes(p.gender)) throw new ValidationError(`gender must be one of ${GENDERS.join(', ')}`);
      if (p.referralCode && !REFERRAL_REASONS.some((r) => r.code === p.referralCode)) throw new ValidationError('Unknown referral reason');
    } catch (e) {
      if (e instanceof ValidationError) return res.status(400).json({ error: e.message });
      throw e;
    }

    const payer = db.prepare('SELECT Id FROM payers WHERE NAME = ?').get(p.payer);
    if (!payer) return res.status(400).json({ error: `Unknown payer: ${p.payer}` });

    const now = new Date().toISOString();
    const encounterId = randomUUID();
    const referral = REFERRAL_REASONS.find((r) => r.code === p.referralCode);

    db.exec('BEGIN');
    try {
      insert('patients', {
        Id: id, BIRTHDATE: p.birthDate, FIRST: p.firstName, LAST: p.lastName, GENDER: p.gender,
        ADDRESS: p.address, CITY: p.city, STATE: p.state, ZIP: p.zip, TENANT: req.user.tenantId,
      });
      insert('encounters', {
        Id: encounterId, START: now, STOP: now, PATIENT: id, PAYER: payer.Id, ENCOUNTERCLASS: 'ambulatory',
        CODE: '185347001', DESCRIPTION: `Registration (${req.user.name ?? req.user.email})`,
        BASE_ENCOUNTER_COST: 0, TOTAL_CLAIM_COST: 0, PAYER_COVERAGE: 0,
        REASONCODE: referral?.code, REASONDESCRIPTION: referral?.description,
      });
      if (referral) {
        insert(referral.table, {
          START: now.slice(0, 10), PATIENT: id, ENCOUNTER: encounterId, SYSTEM: 'SNOMED-CT',
          CODE: referral.code, DESCRIPTION: referral.description, BASE_COST: 0,
        });
      }
      db.exec('COMMIT');
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }
    audit(res, { resourceId: id, patientId: id });
    res.status(201).json({ id, mrn: id.slice(0, 8).toUpperCase() });
  });
}
