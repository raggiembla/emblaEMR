// Scheduling (Nymbl mock-up, 25.11.2026): "All Appointments" and the week calendar. Front desk and CPOs book
// (patients.write); everyone who can see patients can see the schedule (patients.read). Stays in the EMR.
import { audit } from './audit.js';
import { requirePermission } from './auth.js';
import { APPOINTMENT_STATUSES, APPOINTMENT_TYPES } from './schema.js';
import { cleanName } from './op.js';

const LOCAL = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export function registerAppointmentRoutes(app, db) {
  const route = (handler) => (req, res) => {
    try {
      res.status(req.method === 'POST' ? 201 : 200).json(handler(req, res));
    } catch (e) {
      if (!(e instanceof HttpError)) console.error(e);
      res.status(e.status ?? 500).json({ error: e.message });
    }
  };

  const SELECT = `SELECT a.*, p.FIRST AS first, p.LAST AS last, p.ADDRESS AS address, p.CITY AS city, p.STATE AS state, p.ZIP AS zip,
      d.patient_no, d.address2, d.phone_cell, d.phone_home, o.order_no
    FROM appointments a
    JOIN patients p ON p.Id = a.patient_id
    LEFT JOIN patient_details d ON d.patient_id = a.patient_id
    LEFT JOIN orders o ON o.id = a.order_id`;

  const json = (r, branch) => ({
    id: r.id,
    patientId: r.patient_id,
    patientNo: r.patient_no ?? null,
    patientName: `${cleanName(r.last)}, ${cleanName(r.first)}`,
    provider: r.provider,
    branch,
    orderId: r.order_id,
    rxNo: r.order_no ?? null,
    start: r.start,
    durationMin: r.duration_min,
    type: r.type,
    status: r.status,
    address: [[r.address, r.address2].filter(Boolean).join(', '), r.city, `${r.state ?? ''} ${r.zip ?? ''}`.trim()].filter(Boolean).join(', '),
    cellPhone: r.phone_cell ?? null,
    homePhone: r.phone_home ?? null,
    notes: r.notes,
  });

  const load = (id, user) => {
    const r = db.prepare(`${SELECT} WHERE a.id = ? AND a.tenant_id = ?`).get(id, user.tenantId);
    if (!r) throw new HttpError(404, 'Appointment not found');
    return json(r, user.tenantName);
  };

  /** Another appointment of the same provider that overlaps [start, start + minutes). */
  function clash(provider, start, minutes, tenantId, exceptId = 0) {
    const end = new Date(new Date(`${start}:00Z`).getTime() + minutes * 60000).toISOString().slice(0, 16);
    return db.prepare(
      `SELECT id, start FROM appointments WHERE tenant_id = ? AND provider = ? AND id != ? AND status NOT IN ('cancelled', 'no_show')
       AND start < ? AND strftime('%Y-%m-%dT%H:%M', datetime(replace(start, 'T', ' '), '+' || duration_min || ' minutes')) > ?`,
    ).get(tenantId, provider, exceptId, end, start);
  }

  app.get('/api/appointments', requirePermission('patients.read'), route((req, res) => {
    audit(res, { resourceType: 'Appointment', action: 'search' });
    const { from, to, provider, status } = req.query;
    const where = ['a.tenant_id = ?'];
    const args = [req.user.tenantId];
    if (from && DATE.test(from)) { where.push('a.start >= ?'); args.push(`${from}T00:00`); }
    if (to && DATE.test(to)) { where.push('a.start <= ?'); args.push(`${to}T23:59`); }
    if (provider) { where.push('a.provider = ?'); args.push(String(provider)); }
    if (status) { where.push('a.status = ?'); args.push(String(status)); }
    return db.prepare(`${SELECT} WHERE ${where.join(' AND ')} ORDER BY a.start`).all(...args).map((r) => json(r, req.user.tenantName));
  }));

  app.get('/api/appointments/options', requirePermission('patients.read'), route((req) => {
    const used = db.prepare('SELECT DISTINCT provider AS v FROM appointments WHERE tenant_id = ?').all(req.user.tenantId).map((r) => r.v);
    const practitioners = db.prepare(
      'SELECT DISTINCT primary_practitioner AS v FROM patient_details WHERE primary_branch = ? AND primary_practitioner IS NOT NULL',
    ).all(req.user.tenantId).map((r) => r.v);
    const self = req.user.roles?.includes('cpo') ? [req.user.name] : [];
    return {
      providers: [...new Set([...used, ...practitioners, ...self])].sort(),
      defaultProvider: self[0] ?? used[0] ?? null,
      types: APPOINTMENT_TYPES,
      statuses: APPOINTMENT_STATUSES,
      branch: req.user.tenantName,
    };
  }));

  app.post('/api/appointments', requirePermission('patients.write'), route((req, res) => {
    const { patientId, orderId, provider, start, durationMin = 30, type, notes } = req.body ?? {};
    if (!db.prepare('SELECT 1 FROM patients WHERE Id = ? AND TENANT = ?').get(patientId ?? '', req.user.tenantId)) {
      throw new HttpError(400, 'Pick a patient of this clinic');
    }
    if (orderId && !db.prepare('SELECT 1 FROM orders WHERE id = ? AND patient_id = ?').get(orderId, patientId)) {
      throw new HttpError(400, 'The prescription does not belong to this patient');
    }
    if (!provider?.trim()) throw new HttpError(400, 'Provider is required');
    if (!LOCAL.test(start ?? '') || Number.isNaN(Date.parse(`${start}:00Z`))) throw new HttpError(400, 'Date and time must be YYYY-MM-DDTHH:MM');
    if (!Number.isInteger(durationMin) || durationMin < 5 || durationMin > 480) throw new HttpError(400, 'Duration must be 5 to 480 minutes');
    if (!APPOINTMENT_TYPES.includes(type)) throw new HttpError(400, `Appointment type must be one of ${APPOINTMENT_TYPES.join(', ')}`);
    const other = clash(provider.trim(), start, durationMin, req.user.tenantId);
    if (other) throw new HttpError(409, `${provider.trim()} already has an appointment at ${other.start.replace('T', ' ')}`);
    const ts = new Date().toISOString();
    const r = db.prepare(
      `INSERT INTO appointments (tenant_id, patient_id, order_id, provider, start, duration_min, type, status, notes, created_at, created_by, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'scheduled', ?, ?, ?, ?)`,
    ).run(req.user.tenantId, patientId, orderId || null, provider.trim().slice(0, 80), start, durationMin, type,
      notes?.slice(0, 500) ?? null, ts, req.user.email, ts);
    audit(res, { resourceType: 'Appointment', action: 'create', resourceId: String(r.lastInsertRowid), patientId });
    return load(r.lastInsertRowid, req.user);
  }));

  // Change the status (confirm, check in, complete, cancel, no-show) or move the appointment.
  app.post('/api/appointments/:id', requirePermission('patients.write'), route((req, res) => {
    const current = load(Number(req.params.id), req.user);
    const { status, start } = req.body ?? {};
    if (status !== undefined && !APPOINTMENT_STATUSES.includes(status)) throw new HttpError(400, `status must be one of ${APPOINTMENT_STATUSES.join(', ')}`);
    if (start !== undefined) {
      if (!LOCAL.test(start)) throw new HttpError(400, 'Date and time must be YYYY-MM-DDTHH:MM');
      const other = clash(current.provider, start, current.durationMin, req.user.tenantId, current.id);
      if (other) throw new HttpError(409, `${current.provider} already has an appointment at ${other.start.replace('T', ' ')}`);
    }
    db.prepare('UPDATE appointments SET status = ?, start = ?, updated_at = ? WHERE id = ?')
      .run(status ?? current.status, start ?? current.start, new Date().toISOString(), current.id);
    audit(res, { resourceType: 'Appointment', action: 'update', resourceId: String(current.id), patientId: current.patientId });
    return load(current.id, req.user);
  }));
}
