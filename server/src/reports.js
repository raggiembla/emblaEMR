// Reports (Nymbl mock-up, 25.11.2026): the Productivity and Miscellaneous reports emblaEMR's data supports.
// Financial reports are Business Central's in the BC option (the UI links there). Each report returns
// { title, description, columns: [{ key, label, type? }], rows }. View: orders.read; billing reports: billing.read.
import { audit } from './audit.js';
import { requirePermission } from './auth.js';
import { cleanName } from './op.js';

const DAY = 86400000;
const days = (iso) => (iso ? Math.floor((Date.now() - Date.parse(iso)) / DAY) : null);
const name = (r) => `${cleanName(r.last)}, ${cleanName(r.first)}`;
const ago = (n) => new Date(Date.now() - n * DAY).toISOString();
const col = (key, label, type) => ({ key, label, ...(type && { type }) });

const REPORTS = {
  'purchasing-history': {
    title: 'Purchasing History', description: 'Every purchase order line, newest first, with its status in Business Central.',
    columns: [col('date', 'Date ordered', 'date'), col('po', 'PO #'), col('item', 'Item'), col('vendor', 'Vendor'), col('qty', 'Qty', 'num'),
      col('price', 'Pur. price', 'money'), col('total', 'Total', 'money'), col('bc', 'In BC'), col('bcPo', 'BC PO')],
    run: (db, t) => db.prepare(
      `SELECT p.date_ordered AS date, p.po_no AS po, l.item_no || ' · ' || l.description AS item, l.vendor, l.qty,
              l.pur_price - l.discount AS price, ROUND((l.pur_price - l.discount) * l.qty + l.additional + l.sales_tax + l.shipping, 2) AS total,
              COALESCE(l.bc_status, CASE p.bc_status WHEN 'pending' THEN 'Sending' WHEN 'not_sent' THEN 'Not sent' ELSE p.bc_status END) AS bc,
              l.bc_po_no AS bcPo
       FROM purchase_order_lines l JOIN purchase_orders p ON p.id = l.po_id WHERE p.tenant_id = ? ORDER BY p.created_at DESC, l.line_no`,
    ).all(t),
  },
  'low-inventory': {
    title: 'Low Inventory Stock', description: 'Items with 3 or fewer on stock in Business Central (from the last item sync).',
    columns: [col('itemNo', 'Item'), col('name', 'Description'), col('category', 'Category'), col('vendor', 'Vendor'),
      col('inventory', 'On stock', 'num'), col('cost', 'Unit cost', 'money')],
    run: (db) => db.prepare(
      `SELECT item_no AS itemNo, name, category, vendor, inventory, unit_cost AS cost FROM catalog_items
       WHERE inventory IS NOT NULL AND inventory <= 3 ORDER BY inventory, item_no`,
    ).all(),
  },
  'fabrication-past-due': {
    title: 'Fabrications Past Due Date', description: 'Prescriptions in fabrication for more than 14 days.',
    columns: [col('rx', 'Prescription'), col('patient', 'Patient'), col('practitioner', 'Practitioner'), col('since', 'In fabrication since', 'date'),
      col('days', 'Days', 'num')],
    run: (db, t) => db.prepare(
      `SELECT o.order_no AS rx, o.patient_id, p.FIRST AS first, p.LAST AS last, o.practitioner,
              (SELECT MAX(at) FROM order_events e WHERE e.order_id = o.id AND e.status = 'fabrication') AS since
       FROM orders o JOIN patients p ON p.Id = o.patient_id WHERE o.tenant_id = ? AND o.status = 'fabrication'`,
    ).all(t).map((r) => ({ ...r, patient: name(r), days: days(r.since) })).filter((r) => r.days > 14).sort((a, b) => b.days - a.days),
  },
  'delivered-not-billed': {
    title: 'Delivered Prescriptions Not Billed', description: 'Delivered prescriptions whose job Business Central has not invoiced yet.',
    columns: [col('rx', 'Prescription'), col('patient', 'Patient'), col('delivered', 'Delivered', 'date'), col('total', 'Total', 'money'),
      col('job', 'BC job'), col('state', 'BC state')],
    run: (db, t) => db.prepare(
      `SELECT o.order_no AS rx, o.patient_id, p.FIRST AS first, p.LAST AS last,
              (SELECT MAX(at) FROM order_events e WHERE e.order_id = o.id AND e.status = 'delivered') AS delivered,
              (SELECT ROUND(SUM(qty * unit_price), 2) FROM order_items WHERE order_id = o.id) AS total,
              (SELECT bc_no FROM bc_links WHERE entity = 'order' AND local_id = o.id) AS job,
              (SELECT COUNT(*) FROM integration_outbox m WHERE m.order_id = o.id AND m.status = 'failed') AS failed,
              (SELECT COUNT(*) FROM integration_outbox m WHERE m.order_id = o.id AND m.status = 'pending') AS pending
       FROM orders o JOIN patients p ON p.Id = o.patient_id
       WHERE o.tenant_id = ? AND o.status = 'delivered'
         AND NOT EXISTS (SELECT 1 FROM order_events e WHERE e.order_id = o.id AND e.type = 'erp' AND e.note LIKE '%invoiced in Business Central%')`,
    ).all(t).map((r) => ({ ...r, patient: name(r), state: r.failed ? 'Needs attention' : r.pending ? 'Sending' : r.job ? 'Not invoiced yet' : 'Not sent (region)' })),
  },
  'avg-days-to-deliver': {
    title: 'Average Days To Deliver By Device Type', description: 'From prescription created to delivered, for delivered prescriptions.',
    columns: [col('type', 'Device type'), col('count', 'Delivered', 'num'), col('avg', 'Average days', 'num'), col('min', 'Fastest', 'num'), col('max', 'Slowest', 'num')],
    run: (db, t) => {
      const rows = db.prepare(
        `SELECT o.order_type AS type, o.created_at AS created,
                (SELECT MAX(at) FROM order_events e WHERE e.order_id = o.id AND e.status = 'delivered') AS delivered
         FROM orders o WHERE o.tenant_id = ? AND o.status = 'delivered'`,
      ).all(t);
      const by = new Map();
      for (const r of rows) {
        const d = Math.max(0, (Date.parse(r.delivered) - Date.parse(r.created)) / DAY);
        by.set(r.type, [...(by.get(r.type) ?? []), d]);
      }
      return [...by].map(([type, ds]) => ({
        type: type === 'prosthesis' ? 'Prosthetic' : 'Orthotic', count: ds.length,
        avg: Math.round((ds.reduce((s, d) => s + d, 0) / ds.length) * 10) / 10, min: Math.round(Math.min(...ds) * 10) / 10, max: Math.round(Math.max(...ds) * 10) / 10,
      }));
    },
  },
  'new-patients': {
    title: 'New Patients', description: 'Patients registered in the last 90 days.',
    columns: [col('no', 'Patient #', 'num'), col('patient', 'Patient'), col('dob', 'Date of birth', 'date'), col('created', 'Registered', 'date'),
      col('by', 'Registered by'), col('practitioner', 'Primary practitioner')],
    run: (db, t) => db.prepare(
      `SELECT d.patient_no AS no, p.Id AS patient_id, p.FIRST AS first, p.LAST AS last, p.BIRTHDATE AS dob, d.created_at AS created,
              d.created_by AS by, d.primary_practitioner AS practitioner
       FROM patient_details d JOIN patients p ON p.Id = d.patient_id
       WHERE d.primary_branch = ? AND d.created_by <> 'migration' AND d.created_at >= ? ORDER BY d.created_at DESC`,
    ).all(t, ago(90)).map((r) => ({ ...r, patient: name(r) })),
  },
  'rx-status-changes': {
    title: 'Prescription Status Change Tracking', description: 'Every status change of a prescription in the last 60 days.',
    columns: [col('at', 'When', 'datetime'), col('rx', 'Prescription'), col('patient', 'Patient'), col('status', 'New status'), col('by', 'By'), col('note', 'Note')],
    run: (db, t) => db.prepare(
      `SELECT e.at, o.order_no AS rx, o.patient_id, p.FIRST AS first, p.LAST AS last, e.status, e.actor AS by, e.note
       FROM order_events e JOIN orders o ON o.id = e.order_id JOIN patients p ON p.Id = o.patient_id
       WHERE o.tenant_id = ? AND e.type IN ('created', 'status') AND e.at >= ? ORDER BY e.at DESC`,
    ).all(t, ago(60)).map((r) => ({ ...r, patient: name(r) })),
  },
  'claim-status': {
    title: 'Claim Status Change Tracking', permission: 'billing.read', description: 'Each claim, its status and how long it has had it.',
    columns: [col('id', 'Claim', 'num'), col('rx', 'Prescription'), col('patient', 'Patient'), col('payer', 'Payer'), col('status', 'Status'),
      col('since', 'Status since', 'date'), col('days', 'Days', 'num'), col('balance', 'Balance', 'money')],
    run: (db, t) => db.prepare(
      `SELECT c.id, o.order_no AS rx, c.patient_id, p.FIRST AS first, p.LAST AS last, c.payer, c.status, c.status_at AS since,
              CASE WHEN c.status = 'written_off' THEN 0 ELSE ROUND(c.total - c.paid, 2) END AS balance
       FROM claims c JOIN orders o ON o.id = c.order_id JOIN patients p ON p.Id = c.patient_id WHERE c.tenant_id = ? ORDER BY c.status_at DESC`,
    ).all(t).map((r) => ({ ...r, patient: name(r), days: days(r.since) })),
  },
  'outstanding-balances': {
    title: 'Outstanding Balances', permission: 'billing.read', description: 'Claims with money still owed, oldest first.',
    columns: [col('id', 'Claim', 'num'), col('patient', 'Patient'), col('payer', 'Payer'), col('dos', 'Date of service', 'date'), col('total', 'Total', 'money'),
      col('balance', 'Balance', 'money'), col('aging', 'Aging (days)', 'num')],
    run: (db, t) => db.prepare(
      `SELECT c.id, c.patient_id, p.FIRST AS first, p.LAST AS last, c.payer, c.date_of_service AS dos, c.total, ROUND(c.total - c.paid, 2) AS balance
       FROM claims c JOIN patients p ON p.Id = c.patient_id
       WHERE c.tenant_id = ? AND c.status NOT IN ('paid', 'written_off') AND c.total - c.paid > 0 ORDER BY c.date_of_service`,
    ).all(t).map((r) => ({ ...r, patient: name(r), aging: days(r.dos) })),
  },
  'practitioner-visits': {
    title: 'Practitioner Monthly Visit Counts', description: 'Appointments per provider and month, and how many were completed.',
    columns: [col('provider', 'Provider'), col('month', 'Month'), col('total', 'Appointments', 'num'), col('completed', 'Completed', 'num'),
      col('noShow', 'No-show / cancelled', 'num')],
    run: (db, t) => db.prepare(
      `SELECT provider, substr(start, 1, 7) AS month, COUNT(*) AS total, SUM(status = 'completed') AS completed,
              SUM(status IN ('no_show', 'cancelled')) AS noShow
       FROM appointments WHERE tenant_id = ? GROUP BY provider, month ORDER BY month DESC, provider`,
    ).all(t),
  },
  'patient-last-touch': {
    title: 'Patient Last Touch', description: 'When each patient was last in contact with the clinic: visit, prescription, appointment or CRM activity.',
    columns: [col('no', 'Patient #', 'num'), col('patient', 'Patient'), col('lastTouch', 'Last touch', 'date'), col('days', 'Days ago', 'num'), col('what', 'What')],
    run: (db, t) => db.prepare(
      `SELECT d.patient_no AS no, p.Id AS patient_id, p.FIRST AS first, p.LAST AS last,
              (SELECT MAX(START) FROM encounters WHERE PATIENT = p.Id) AS visit,
              (SELECT MAX(e.at) FROM order_events e JOIN orders o ON o.id = e.order_id WHERE o.patient_id = p.Id) AS rx,
              (SELECT MAX(start) FROM appointments WHERE patient_id = p.Id AND start <= strftime('%Y-%m-%dT%H:%M', 'now')) AS appt,
              (SELECT MAX(activity_date) FROM crm_activities WHERE patient_id = p.Id) AS crm
       FROM patients p LEFT JOIN patient_details d ON d.patient_id = p.Id WHERE p.TENANT = ? AND p.DEATHDATE = ''`,
    ).all(t).map((r) => {
      const touches = [['Visit', r.visit], ['Prescription', r.rx], ['Appointment', r.appt], ['CRM activity', r.crm]].filter(([, v]) => v);
      const [what, lastTouch] = touches.sort((a, b) => (a[1] < b[1] ? 1 : -1))[0] ?? ['—', null];
      return { no: r.no, patient_id: r.patient_id, patient: name(r), lastTouch, days: days(lastTouch), what };
    }).sort((a, b) => (b.days ?? 0) - (a.days ?? 0)),
  },
  'cancelled-appointments': {
    title: 'Cancelled Appointments to Reschedule', description: 'Cancelled appointments, to call the patient and book again.',
    columns: [col('start', 'Was booked for', 'datetime'), col('patient', 'Patient'), col('type', 'Type'), col('provider', 'Provider'), col('phone', 'Phone')],
    run: (db, t) => apptList(db, t, 'cancelled'),
  },
  'no-show-appointments': {
    title: 'No Show Appointments to Reschedule', description: 'Appointments the patient did not come to.',
    columns: [col('start', 'Was booked for', 'datetime'), col('patient', 'Patient'), col('type', 'Type'), col('provider', 'Provider'), col('phone', 'Phone')],
    run: (db, t) => apptList(db, t, 'no_show'),
  },
  'patient-birthday': {
    title: 'Patient Birthday', description: 'Patients with a birthday this month.',
    columns: [col('day', 'Birthday'), col('patient', 'Patient'), col('dob', 'Date of birth', 'date'), col('turns', 'Turns', 'num'), col('phone', 'Phone')],
    run: (db, t) => {
      const month = String(new Date().getMonth() + 1).padStart(2, '0');
      return db.prepare(
        `SELECT p.Id AS patient_id, p.FIRST AS first, p.LAST AS last, p.BIRTHDATE AS dob, COALESCE(d.phone_cell, d.phone_home) AS phone
         FROM patients p LEFT JOIN patient_details d ON d.patient_id = p.Id
         WHERE p.TENANT = ? AND p.DEATHDATE = '' AND substr(p.BIRTHDATE, 6, 2) = ? ORDER BY substr(p.BIRTHDATE, 9, 2)`,
      ).all(t, month).map((r) => ({ ...r, patient: name(r), day: r.dob.slice(5), turns: new Date().getFullYear() - Number(r.dob.slice(0, 4)) }));
    },
  },
  'referral-source': {
    title: 'Patients with Referral Source', description: 'Patients linked to a referral source in CRM activities.',
    columns: [col('patient', 'Patient'), col('facility', 'Facility'), col('physician', 'Physician'), col('therapist', 'Therapist'),
      col('lastActivity', 'Last activity', 'date'), col('count', 'Activities', 'num')],
    run: (db, t) => db.prepare(
      `SELECT a.patient_id, p.FIRST AS first, p.LAST AS last, MAX(a.facility) AS facility, MAX(a.physician) AS physician,
              MAX(a.therapist) AS therapist, MAX(a.activity_date) AS lastActivity, COUNT(*) AS count
       FROM crm_activities a JOIN patients p ON p.Id = a.patient_id WHERE a.tenant_id = ? GROUP BY a.patient_id ORDER BY lastActivity DESC`,
    ).all(t).map((r) => ({ ...r, patient: name(r) })),
  },
};

function apptList(db, tenantId, status) {
  return db.prepare(
    `SELECT a.start, a.patient_id, p.FIRST AS first, p.LAST AS last, a.type, a.provider, COALESCE(d.phone_cell, d.phone_home) AS phone
     FROM appointments a JOIN patients p ON p.Id = a.patient_id LEFT JOIN patient_details d ON d.patient_id = a.patient_id
     WHERE a.tenant_id = ? AND a.status = ? ORDER BY a.start DESC`,
  ).all(tenantId, status).map((r) => ({ ...r, patient: name(r) }));
}

export function registerReportRoutes(app, db) {
  app.get('/api/reports', requirePermission('orders.read'), (req, res) => {
    res.json(Object.entries(REPORTS)
      .filter(([, r]) => req.user.permissions.includes(r.permission ?? 'orders.read'))
      .map(([key, r]) => ({ key, title: r.title })));
  });

  app.get('/api/reports/:key', requirePermission('orders.read'), (req, res) => {
    const r = REPORTS[req.params.key];
    if (!r) return res.status(404).json({ error: 'Unknown report' });
    if (!req.user.permissions.includes(r.permission ?? 'orders.read')) return res.status(403).json({ error: `Missing permission ${r.permission}` });
    audit(res, { resourceType: 'Report', action: 'read', resourceId: req.params.key });
    try {
      const rows = r.run(db, req.user.tenantId).map(({ first, last, ...row }) => row);
      res.json({ key: req.params.key, title: r.title, description: r.description, columns: r.columns, rows, generatedAt: new Date().toISOString() });
    } catch (e) {
      console.error(e);
      res.status(500).json({ error: e.message });
    }
  });
}
