// LMN Patient Dashboard (Nymbl mock-up, 25.11.2026): Letter of Medical Necessity evaluations. A therapist (PT/OT)
// evaluates the patient; the signed letter supports the prescription toward the insurer. Clinical documentation:
// stays in the EMR, nothing goes to Business Central. Read: orders.read (billing needs it for claims). Write: orders.write.
import { audit } from './audit.js';
import { requirePermission } from './auth.js';
import { LMN_STATUSES } from './schema.js';
import { cleanName } from './op.js';

const DATE = /^\d{4}-\d{2}-\d{2}$/;
// Made-up therapists offered in the form, besides those already used in the clinic.
const THERAPISTS = ['Avery Brooks, OT', 'Morgan Ellis, PT', 'Riley Chen, PT'];

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export function registerLmnRoutes(app, db) {
  const route = (handler) => (req, res) => {
    try {
      res.status(req.method === 'POST' ? 201 : 200).json(handler(req, res));
    } catch (e) {
      if (!(e instanceof HttpError)) console.error(e);
      res.status(e.status ?? 500).json({ error: e.message });
    }
  };

  const SELECT = `SELECT l.*, p.FIRST AS first, p.LAST AS last, p.BIRTHDATE AS birth_date, d.patient_no,
      o.order_no, (SELECT c.name FROM order_items oi JOIN catalog_items c ON c.item_no = oi.item_no
                   WHERE oi.order_id = o.id ORDER BY oi.id LIMIT 1) AS rx_item
    FROM lmn_evaluations l
    JOIN patients p ON p.Id = l.patient_id
    LEFT JOIN patient_details d ON d.patient_id = l.patient_id
    LEFT JOIN orders o ON o.id = l.order_id`;

  const json = (r) => ({
    id: r.id,
    patientId: r.patient_id,
    patientNo: r.patient_no ?? null,
    patientName: `${cleanName(r.first)} ${cleanName(r.last)}`,
    birthDate: r.birth_date,
    orderId: r.order_id,
    prescription: r.order_no ? `${r.order_no}${r.rx_item ? ` | ${r.rx_item}` : ''}` : null,
    therapist: r.therapist,
    practitioner: r.practitioner,
    status: r.status,
    appointmentDate: r.appointment_date,
    uploaded: !!r.uploaded,
    createdAt: r.created_at,
    elapsedDays: Math.floor((Date.now() - Date.parse(r.created_at)) / 86400000),
  });

  const load = (id, tenantId) => {
    const r = db.prepare(`${SELECT} WHERE l.id = ? AND l.tenant_id = ?`).get(id, tenantId);
    if (!r) throw new HttpError(404, 'Evaluation not found');
    return json(r);
  };

  app.get('/api/lmn', requirePermission('orders.read'), route((req, res) => {
    audit(res, { resourceType: 'LMN', action: 'search' });
    const { practitioner, therapist, from, to } = req.query;
    const where = ['l.tenant_id = ?'];
    const args = [req.user.tenantId];
    if (practitioner) { where.push('l.practitioner = ?'); args.push(String(practitioner)); }
    if (therapist) { where.push('l.therapist = ?'); args.push(String(therapist)); }
    if (from && DATE.test(from)) { where.push('substr(l.created_at, 1, 10) >= ?'); args.push(from); }
    if (to && DATE.test(to)) { where.push('substr(l.created_at, 1, 10) <= ?'); args.push(to); }
    return db.prepare(`${SELECT} WHERE ${where.join(' AND ')} ORDER BY l.created_at DESC`).all(...args).map(json);
  }));

  app.get('/api/lmn/options', requirePermission('orders.read'), route((req) => {
    const used = (col) => db.prepare(`SELECT DISTINCT ${col} AS v FROM lmn_evaluations WHERE tenant_id = ? AND ${col} IS NOT NULL`)
      .all(req.user.tenantId).map((r) => r.v);
    return {
      therapists: [...new Set([...THERAPISTS, ...used('therapist')])].sort(),
      practitioners: [...new Set([...used('practitioner'), ...(req.user.roles?.includes('cpo') ? [req.user.name] : [])])].sort(),
      statuses: LMN_STATUSES,
      defaultPractitioner: req.user.roles?.includes('cpo') ? req.user.name : null,
    };
  }));

  // New Evaluation: for a patient of this clinic, optionally tied to one of their prescriptions (cases).
  app.post('/api/lmn', requirePermission('orders.write'), route((req, res) => {
    const { patientId, orderId, therapist, practitioner, appointmentDate, notes } = req.body ?? {};
    if (!db.prepare('SELECT 1 FROM patients WHERE Id = ? AND TENANT = ?').get(patientId ?? '', req.user.tenantId)) {
      throw new HttpError(400, 'Pick a patient of this clinic');
    }
    if (orderId && !db.prepare('SELECT 1 FROM orders WHERE id = ? AND patient_id = ?').get(orderId, patientId)) {
      throw new HttpError(400, 'The prescription does not belong to this patient');
    }
    if (!therapist?.trim()) throw new HttpError(400, 'Therapist is required');
    if (appointmentDate && !DATE.test(appointmentDate)) throw new HttpError(400, 'Appointment date must be YYYY-MM-DD');
    const ts = new Date().toISOString();
    const r = db.prepare(
      `INSERT INTO lmn_evaluations (tenant_id, patient_id, order_id, therapist, practitioner, status, appointment_date, uploaded,
                                    notes, created_at, created_by, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?)`,
    ).run(req.user.tenantId, patientId, orderId || null, therapist.trim().slice(0, 80), (practitioner || req.user.name || '').slice(0, 80) || null,
      appointmentDate ? 'scheduled' : 'started', appointmentDate || null, notes?.slice(0, 500) ?? null, ts, req.user.email, ts);
    audit(res, { resourceType: 'LMN', action: 'create', resourceId: String(r.lastInsertRowid), patientId });
    return load(r.lastInsertRowid, req.user.tenantId);
  }));

  // Update: status, appointment date, evaluation uploaded.
  app.post('/api/lmn/:id', requirePermission('orders.write'), route((req, res) => {
    const current = load(Number(req.params.id), req.user.tenantId);
    const { status, appointmentDate, uploaded } = req.body ?? {};
    if (status !== undefined && !LMN_STATUSES.includes(status)) throw new HttpError(400, `status must be one of ${LMN_STATUSES.join(', ')}`);
    if (appointmentDate && !DATE.test(appointmentDate)) throw new HttpError(400, 'Appointment date must be YYYY-MM-DD');
    db.prepare(
      `UPDATE lmn_evaluations SET status = ?, appointment_date = ?, uploaded = ?, updated_at = ? WHERE id = ?`,
    ).run(status ?? current.status, appointmentDate === undefined ? current.appointmentDate : appointmentDate || null,
      uploaded === undefined ? (current.uploaded ? 1 : 0) : (uploaded ? 1 : 0), new Date().toISOString(), current.id);
    audit(res, { resourceType: 'LMN', action: 'update', resourceId: String(current.id), patientId: current.patientId });
    return load(current.id, req.user.tenantId);
  }));
}
