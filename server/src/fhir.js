// A small, read-only FHIR R4 API over the same data, with the same tenant scoping, roles and audit log:
//   GET /fhir/r4/metadata                          CapabilityStatement (public)
//   GET /fhir/r4/Patient?name=&birthdate=&gender=  and /Patient/:id
//   GET /fhir/r4/Condition?patient=                diagnoses (SNOMED)
//   GET /fhir/r4/DeviceRequest?patient=&status=    orders, one DeviceRequest per order line (HCPCS)
// This is the shape an integration partner, a data platform or another EMR would read.
import { audit } from './audit.js';
import { can } from './auth.js';
import { cleanName } from './op.js';
import { REGION, REGION_TENANTS } from './region.js';

const SNOMED = 'http://snomed.info/sct';
const HCPCS = 'https://www.cms.gov/Medicare/Coding/HCPCSReleaseCodeSets';
const MRN = (tenantId) => `urn:emblaemr:${tenantId}:mrn`;

// Order workflow → DeviceRequest.status
const DEVICE_REQUEST_STATUS = {
  referral: 'draft', evaluation: 'active', measurement: 'active', fabrication: 'active', fitting: 'active',
  delivered: 'completed', cancelled: 'revoked',
};

const outcome = (res, status, code, diagnostics) =>
  res.status(status).type('application/fhir+json').json({
    resourceType: 'OperationOutcome',
    issue: [{ severity: 'error', code, diagnostics }],
  });

const send = (res, resource) => res.type('application/fhir+json').json(resource);

function bundle(req, resources) {
  const base = `${req.protocol}://${req.get('host')}/fhir/r4`;
  return {
    resourceType: 'Bundle',
    type: 'searchset',
    total: resources.length,
    link: [{ relation: 'self', url: `${req.protocol}://${req.get('host')}${req.originalUrl}` }],
    entry: resources.map((r) => ({ fullUrl: `${base}/${r.resourceType}/${r.id}`, resource: r, search: { mode: 'match' } })),
  };
}

function patientResource(p) {
  return {
    resourceType: 'Patient',
    id: p.Id,
    meta: { tag: [{ system: 'urn:emblaemr:tenant', code: p.TENANT }] },
    identifier: [{ use: 'usual', system: MRN(p.TENANT), value: p.Id.slice(0, 8).toUpperCase() }],
    name: [{ use: 'official', family: cleanName(p.LAST), given: [cleanName(p.FIRST)] }],
    gender: p.GENDER === 'M' ? 'male' : p.GENDER === 'F' ? 'female' : 'unknown',
    birthDate: p.BIRTHDATE,
    ...(p.DEATHDATE ? { deceasedDateTime: p.DEATHDATE } : { deceasedBoolean: false }),
    address: [{ line: [p.ADDRESS], city: p.CITY, state: p.STATE, postalCode: p.ZIP, country: 'US' }],
    managingOrganization: { display: REGION_TENANTS.find((t) => t.id === p.TENANT)?.name },
  };
}

function conditionResource(c, i) {
  return {
    resourceType: 'Condition',
    id: `${c.PATIENT}-${c.CODE}-${i}`,
    clinicalStatus: { coding: [{ system: 'http://terminology.hl7.org/CodeSystem/condition-clinical', code: c.STOP ? 'resolved' : 'active' }] },
    code: { coding: [{ system: SNOMED, code: c.CODE, display: c.DESCRIPTION }], text: c.DESCRIPTION },
    subject: { reference: `Patient/${c.PATIENT}` },
    onsetDateTime: c.START,
    ...(c.STOP ? { abatementDateTime: c.STOP } : {}),
  };
}

function deviceRequestResource(o, line) {
  return {
    resourceType: 'DeviceRequest',
    id: `${o.id}-${line.id}`,
    // All lines of one order share a group identifier, like a requisition.
    groupIdentifier: { system: `urn:emblaemr:${o.tenant_id}:order`, value: o.order_no },
    status: DEVICE_REQUEST_STATUS[o.status] ?? 'unknown',
    intent: 'order',
    codeCodeableConcept: {
      coding: [{ system: HCPCS, code: line.hcpcs, display: line.name }],
      text: line.name,
    },
    parameter: [
      { code: { text: 'quantity' }, valueQuantity: { value: line.qty } },
      ...(o.side ? [{ code: { text: 'laterality' }, valueCodeableConcept: { text: o.side } }] : []),
    ],
    subject: { reference: `Patient/${o.patient_id}` },
    authoredOn: o.created_at,
    requester: o.practitioner ? { display: o.practitioner } : undefined,
    ...(o.diagnosis_code
      ? { reasonCode: [{ coding: [{ system: SNOMED, code: o.diagnosis_code, display: o.diagnosis }], text: o.diagnosis }] }
      : {}),
  };
}

export function registerFhirRoutes(app, db) {
  app.get('/fhir/r4/metadata', (_req, res) => send(res, {
    resourceType: 'CapabilityStatement',
    status: 'active',
    date: new Date().toISOString().slice(0, 10),
    kind: 'instance',
    software: { name: 'emblaEMR', version: '0.4.0' },
    implementation: { description: `emblaEMR, ${REGION.name} region` },
    fhirVersion: '4.0.1',
    format: ['application/fhir+json'],
    rest: [{
      mode: 'server',
      security: { description: 'Bearer token from the emblaEMR control plane. Results are limited to the clinic in the token.' },
      resource: [
        { type: 'Patient', interaction: [{ code: 'read' }, { code: 'search-type' }],
          searchParam: ['name', 'birthdate', 'gender', '_count'].map((name) => ({ name, type: name === 'birthdate' ? 'date' : 'string' })) },
        { type: 'Condition', interaction: [{ code: 'search-type' }], searchParam: [{ name: 'patient', type: 'reference' }] },
        { type: 'DeviceRequest', interaction: [{ code: 'read' }, { code: 'search-type' }],
          searchParam: [{ name: 'patient', type: 'reference' }, { name: 'status', type: 'token' }] },
      ],
    }],
  }));

  /** The patient must be in the user's clinic; otherwise "not found". */
  const ownPatient = (req, id) => db.prepare('SELECT * FROM patients WHERE Id = ? AND TENANT = ?').get(id, req.user.tenantId);
  const needs = (req, res, permission) => {
    if (can(req, permission)) return true;
    outcome(res, 403, 'forbidden', `Your role does not allow this (needs ${permission})`);
    return false;
  };
  const patientParam = (req) => req.query.patient?.toString().replace(/^Patient\//, '');

  function registerAuthenticated(app) {
    app.get('/fhir/r4/Patient', (req, res) => {
      audit(res, { resourceType: 'FHIR Patient', action: 'search', resourceId: new URLSearchParams(req.query).toString() || null });
      if (!needs(req, res, 'patients.read')) return;
      const where = ['TENANT = ?'];
      const params = [req.user.tenantId];
      if (req.query.name) {
        where.push('(FIRST LIKE ? OR LAST LIKE ?)');
        params.push(`%${req.query.name}%`, `%${req.query.name}%`);
      }
      if (req.query.birthdate) { where.push('BIRTHDATE = ?'); params.push(String(req.query.birthdate)); }
      if (req.query.gender) { where.push('GENDER = ?'); params.push(req.query.gender === 'male' ? 'M' : 'F'); }
      const count = Math.min(Number(req.query._count ?? 50), 200);
      const rows = db.prepare(`SELECT * FROM patients WHERE ${where.join(' AND ')} ORDER BY LAST, FIRST LIMIT ?`).all(...params, count);
      send(res, bundle(req, rows.map(patientResource)));
    });

    app.get('/fhir/r4/Patient/:id', (req, res) => {
      audit(res, { resourceType: 'FHIR Patient', resourceId: req.params.id, patientId: req.params.id });
      if (!needs(req, res, 'patients.read')) return;
      const p = ownPatient(req, req.params.id);
      if (!p) return outcome(res, 404, 'not-found', `Patient/${req.params.id} not found`);
      send(res, patientResource(p));
    });

    app.get('/fhir/r4/Condition', (req, res) => {
      const patientId = patientParam(req);
      audit(res, { resourceType: 'FHIR Condition', action: 'search', patientId });
      if (!needs(req, res, 'clinical.read')) return;
      if (!patientId) return outcome(res, 400, 'required', 'The patient search parameter is required');
      if (!ownPatient(req, patientId)) return send(res, bundle(req, []));
      const rows = db.prepare('SELECT * FROM conditions WHERE PATIENT = ? ORDER BY START DESC').all(patientId);
      send(res, bundle(req, rows.map(conditionResource)));
    });

    const deviceRequests = (orders) => orders.flatMap((o) =>
      db.prepare(
        `SELECT oi.id, oi.qty, c.hcpcs, c.name FROM order_items oi JOIN catalog_items c ON c.item_no = oi.item_no
         WHERE oi.order_id = ? ORDER BY oi.id`,
      ).all(o.id).map((line) => deviceRequestResource(o, line)));

    app.get('/fhir/r4/DeviceRequest', (req, res) => {
      const patientId = patientParam(req);
      audit(res, { resourceType: 'FHIR DeviceRequest', action: 'search', patientId });
      if (!needs(req, res, 'orders.read')) return;
      const where = ['tenant_id = ?'];
      const params = [req.user.tenantId];
      if (patientId) { where.push('patient_id = ?'); params.push(patientId); }
      let resources = deviceRequests(db.prepare(`SELECT * FROM orders WHERE ${where.join(' AND ')} ORDER BY created_at DESC`).all(...params));
      if (req.query.status) resources = resources.filter((r) => r.status === req.query.status);
      send(res, bundle(req, resources));
    });

    app.get('/fhir/r4/DeviceRequest/:id', (req, res) => {
      const [orderId, lineId] = [req.params.id.slice(0, 36), req.params.id.slice(37)];
      const o = db.prepare('SELECT * FROM orders WHERE id = ? AND tenant_id = ?').get(orderId, req.user.tenantId);
      audit(res, { resourceType: 'FHIR DeviceRequest', resourceId: req.params.id, patientId: o?.patient_id });
      if (!needs(req, res, 'orders.read')) return;
      const r = o && deviceRequests([o]).find((x) => x.id === `${orderId}-${lineId}`);
      if (!r) return outcome(res, 404, 'not-found', `DeviceRequest/${req.params.id} not found`);
      send(res, r);
    });

    app.use('/fhir', (req, res) => outcome(res, 404, 'not-supported', `${req.method} ${req.originalUrl} is not supported`));
  }

  return { registerAuthenticated };
}
