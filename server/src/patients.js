// UC-01 Create patient (front desk or CPO), modelled on Nymbl's New Patient Intake. Design and requirements:
// dev/embla/design-dsl/usecases (view UC01_Create_Patient, docs/02-uc01-create-patient.md).
//
// The Synthea tables are the patient record, so a new patient is written into the same tables: a row in `patients`
// (name, DOB, sex, SSN, marital status, address), a row in `patient_details` (patient number, branch, practitioner,
// phones, email, …), a registration visit in `encounters` that carries the insurance (the rest of the app reads the
// payer from the latest visit), and optionally the referral diagnosis in `conditions` or `procedures`, so the
// patient shows up as an O&P patient and the order form can use it.
//
// Nothing goes to Business Central here (ADR-0003). The BC customer is created with the patient's first job.
import { randomUUID } from 'node:crypto';
import { audit } from './audit.js';
import { requirePermission } from './auth.js';
import { nextPatientNo } from './schema.js';
import { REGION_ID } from './region.js';

// Referral reasons the front desk can pick from the referral letter. SNOMED codes the O&P filter knows (op.js).
export const REFERRAL_REASONS = [
  { code: '161622006', description: 'History of lower limb amputation (situation)', table: 'conditions' },
  { code: '203646004', description: 'Adolescent idiopathic scoliosis (disorder)', table: 'conditions' },
  { code: '737617004', description: 'Referral to prosthetic service (procedure)', table: 'procedures' },
];

const GENDERS = ['F', 'M'];
// Synthea's marital codes.
export const MARITAL = { M: 'Married', S: 'Single', D: 'Divorced', W: 'Widowed' };
const EMPLOYMENT = ['Employed full-time', 'Employed part-time', 'Self-employed', 'Unemployed', 'Retired', 'Student', 'Disabled'];
const COUNTRIES = { US: 'United States', IS: 'Iceland', AU: 'Australia', SE: 'Sweden', NO: 'Norway', DK: 'Denmark', FR: 'France', NL: 'Netherlands', GB: 'United Kingdom' };
const DEFAULT_COUNTRY = { us: 'US', eu: 'IS', au: 'AU' };
const US_STATES = ['AL', 'AK', 'AZ', 'AR', 'CA', 'CO', 'CT', 'DE', 'DC', 'FL', 'GA', 'HI', 'ID', 'IL', 'IN', 'IA', 'KS', 'KY',
  'LA', 'ME', 'MD', 'MA', 'MI', 'MN', 'MS', 'MO', 'MT', 'NE', 'NV', 'NH', 'NJ', 'NM', 'NY', 'NC', 'ND', 'OH', 'OK', 'OR', 'PA',
  'RI', 'SC', 'SD', 'TN', 'TX', 'UT', 'VT', 'VA', 'WA', 'WV', 'WI', 'WY'];
// The national ID is called SSN in the US. It stays in the EMR: never shown in full by the API, never sent to BC.
const ID_LABEL = { us: 'SSN', eu: 'National ID', au: 'Medicare number' };

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PHONE = /^\+?[\d\s().-]{7,25}$/;
const isPhone = (v) => PHONE.test(v) && v.replace(/\D/g, '').length >= 7;
const US_SSN = /^\d{3}-?\d{2}-?\d{4}$/;

class ValidationError extends Error {}

function text(body, key, { required = false, max = 100, label = key } = {}) {
  const v = typeof body[key] === 'string' ? body[key].trim() : '';
  if (required && !v) throw new ValidationError(`${label} is required`);
  if (v.length > max) throw new ValidationError(`${label} is too long (max ${max} characters)`);
  return v;
}

function oneOf(value, allowed, label) {
  if (value && !allowed.includes(value)) throw new ValidationError(`${label} must be one of ${allowed.join(', ')}`);
  return value;
}

/** Masks an SSN or national ID for display: only the last 4 characters are shown. */
export const maskId = (v) => (v ? `•••-••-${String(v).replace(/\D/g, '').slice(-4)}` : null);

export function registerPatientRoutes(app, db) {
  const columnsOf = (table) => new Set(db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name));
  const cols = { patients: columnsOf('patients'), encounters: columnsOf('encounters'),
    conditions: columnsOf('conditions'), procedures: columnsOf('procedures'), patient_details: columnsOf('patient_details') };

  /** Inserts the keys of `row` that the table has. Synthea tables get '' for every other column; ours get NULL. */
  function insert(table, row) {
    const names = [...cols[table]];
    const empty = table === 'patient_details' ? null : '';
    const values = names.map((n) => (row[n] == null || row[n] === '' ? empty : String(row[n])));
    db.prepare(`INSERT INTO ${table} (${names.map((n) => `"${n}"`).join(', ')}) VALUES (${names.map(() => '?').join(', ')})`)
      .run(...values);
  }

  /** CPOs who are primary practitioner for a patient in this clinic, plus the signed-in user if they are a CPO. */
  function practitionersOf(user) {
    const names = new Set(db.prepare(
      `SELECT DISTINCT primary_practitioner AS name FROM patient_details
       WHERE primary_branch = ? AND primary_practitioner IS NOT NULL`,
    ).all(user.tenantId).map((r) => r.name));
    if (user.roles?.includes('cpo') && user.name) names.add(user.name);
    return [...names].sort();
  }

  // Reference data for the intake form. Contains no patient data.
  app.get('/api/registration/options', requirePermission('patients.write'), (req, res) => {
    res.json({
      branch: { id: req.user.tenantId, name: req.user.tenantName },
      practitioners: practitionersOf(req.user),
      defaultPractitioner: req.user.roles?.includes('cpo') ? req.user.name : null,
      payers: db.prepare('SELECT NAME AS name FROM payers ORDER BY NAME = \'NO_INSURANCE\', NAME').all().map((r) => r.name),
      referralReasons: REFERRAL_REASONS.map(({ code, description }) => ({ code, description })),
      genders: GENDERS,
      maritalStatuses: Object.entries(MARITAL).map(([code, label]) => ({ code, label })),
      employment: EMPLOYMENT,
      countries: Object.entries(COUNTRIES).map(([code, name]) => ({ code, name })),
      defaultCountry: DEFAULT_COUNTRY[REGION_ID] ?? 'US',
      usStates: US_STATES,
      idLabel: ID_LABEL[REGION_ID] ?? 'National ID',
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
        lastName: text(b, 'lastName', { required: true, max: 60, label: 'Last name' }),
        firstName: text(b, 'firstName', { required: true, max: 60, label: 'First name' }),
        middleName: text(b, 'middleName', { max: 60, label: 'Middle name' }),
        preferredName: text(b, 'preferredName', { max: 60, label: 'Preferred name' }),
        birthDate: text(b, 'birthDate', { required: true, max: 10, label: 'Date of birth' }),
        gender: text(b, 'gender', { required: true, max: 1, label: 'Sex' }),
        ssn: text(b, 'ssn', { max: 20, label: ID_LABEL[REGION_ID] ?? 'National ID' }),
        employment: text(b, 'employment', { max: 40, label: 'Employment' }),
        maritalStatus: text(b, 'maritalStatus', { max: 1, label: 'Marital status' }),
        primaryPractitioner: text(b, 'primaryPractitioner', { max: 80, label: 'Primary practitioner' }),
        address: text(b, 'address', { label: 'Street address' }),
        address2: text(b, 'address2', { label: 'Street address 2' }),
        city: text(b, 'city', { max: 60, label: 'City' }),
        state: text(b, 'state', { max: 30, label: 'State' }),
        zip: text(b, 'zip', { max: 12, label: 'Zip' }),
        country: text(b, 'country', { max: 2, label: 'Country' }) || DEFAULT_COUNTRY[REGION_ID] || 'US',
        phoneCell: text(b, 'phoneCell', { max: 25, label: 'Cell phone' }),
        phoneHome: text(b, 'phoneHome', { max: 25, label: 'Home phone' }),
        phoneWork: text(b, 'phoneWork', { max: 25, label: 'Work phone' }),
        email: text(b, 'email', { max: 120, label: 'Email address' }),
        hospitalId: text(b, 'hospitalId', { max: 40, label: 'Hospital ID' }),
        payer: text(b, 'payer', { max: 60, label: 'Insurance' }) || 'NO_INSURANCE',
        referralCode: text(b, 'referralCode', { max: 20, label: 'Referral reason' }),
        confirmDuplicate: b.confirmDuplicate === true,
      };
      if (!DATE.test(p.birthDate) || Number.isNaN(Date.parse(p.birthDate))) throw new ValidationError('Date of birth must be YYYY-MM-DD');
      if (new Date(p.birthDate) > new Date()) throw new ValidationError('Date of birth is in the future');
      if (new Date(p.birthDate).getFullYear() < 1900) throw new ValidationError('Date of birth is before 1900');
      oneOf(p.gender, GENDERS, 'Sex');
      oneOf(p.maritalStatus, Object.keys(MARITAL), 'Marital status');
      oneOf(p.employment, EMPLOYMENT, 'Employment');
      oneOf(p.country, Object.keys(COUNTRIES), 'Country');
      if (p.country === 'US') oneOf(p.state, US_STATES, 'State');
      if (p.email && !EMAIL.test(p.email)) throw new ValidationError('Email address is not valid');
      for (const [key, label] of [['phoneCell', 'Cell phone'], ['phoneHome', 'Home phone'], ['phoneWork', 'Work phone']]) {
        if (p[key] && !isPhone(p[key])) throw new ValidationError(`${label} is not a valid phone number`);
      }
      if (p.ssn && REGION_ID === 'us' && !US_SSN.test(p.ssn)) throw new ValidationError('SSN must be 9 digits (123-45-6789)');
      if (p.referralCode && !REFERRAL_REASONS.some((r) => r.code === p.referralCode)) throw new ValidationError('Unknown referral reason');
    } catch (e) {
      if (e instanceof ValidationError) return res.status(400).json({ error: e.message });
      throw e;
    }

    const payer = db.prepare('SELECT Id FROM payers WHERE NAME = ?').get(p.payer);
    if (!payer) return res.status(400).json({ error: `Unknown payer: ${p.payer}` });

    // Duplicate check: same first name, last name and date of birth in this clinic. The user may still go ahead
    // (twins with the same name do exist) by sending confirmDuplicate: true.
    const duplicates = db.prepare(
      `SELECT p.Id AS id, d.patient_no AS patientNo, p.FIRST AS firstName, p.LAST AS lastName, p.BIRTHDATE AS birthDate
       FROM patients p LEFT JOIN patient_details d ON d.patient_id = p.Id
       WHERE p.TENANT = ? AND p.BIRTHDATE = ? AND lower(p.FIRST) = lower(?) AND lower(p.LAST) = lower(?)`,
    ).all(req.user.tenantId, p.birthDate, p.firstName, p.lastName);
    if (duplicates.length && !p.confirmDuplicate) {
      return res.status(409).json({ error: 'A patient with the same name and date of birth already exists', duplicates });
    }

    const now = new Date().toISOString();
    const encounterId = randomUUID();
    const referral = REFERRAL_REASONS.find((r) => r.code === p.referralCode);
    let patientNo;

    db.exec('BEGIN');
    try {
      patientNo = nextPatientNo(db);
      insert('patients', {
        Id: id, BIRTHDATE: p.birthDate, SSN: p.ssn, FIRST: p.firstName, MIDDLE: p.middleName, LAST: p.lastName,
        MARITAL: p.maritalStatus, GENDER: p.gender, ADDRESS: p.address, CITY: p.city, STATE: p.state, ZIP: p.zip,
        TENANT: req.user.tenantId,
      });
      insert('patient_details', {
        patient_id: id, patient_no: patientNo, preferred_name: p.preferredName, primary_branch: req.user.tenantId,
        primary_practitioner: p.primaryPractitioner, status: 'active', employment: p.employment, address2: p.address2,
        country: p.country, phone_cell: p.phoneCell, phone_home: p.phoneHome, phone_work: p.phoneWork, email: p.email,
        hospital_id: p.hospitalId, created_at: now, created_by: req.user.email,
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
    res.status(201).json({ id, patientNo, mrn: id.slice(0, 8).toUpperCase() });
  });
}
