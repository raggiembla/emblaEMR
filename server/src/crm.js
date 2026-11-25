// CRM → Activity Log (Nymbl mock-up, 25.11.2026). Referral-relationship activities with follow-up dates.
// View: patients.read; add, edit, delete: patients.write (front desk, CPO). Audited when a patient is linked.
import { audit } from './audit.js';
import { requirePermission } from './auth.js';
import { CRM_TYPES } from './schema.js';
import { cleanName } from './op.js';

const DATE = /^\d{4}-\d{2}-\d{2}$/;

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const text = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '') || null;

export function registerCrmRoutes(app, db) {
  const route = (handler) => (req, res) => {
    try {
      res.status(req.method === 'POST' ? 201 : 200).json(handler(req, res));
    } catch (e) {
      if (!(e instanceof HttpError)) console.error(e);
      res.status(e.status ?? 500).json({ error: e.message });
    }
  };

  const SELECT = `SELECT a.*, p.FIRST AS first, p.LAST AS last, d.patient_no FROM crm_activities a
    LEFT JOIN patients p ON p.Id = a.patient_id LEFT JOIN patient_details d ON d.patient_id = a.patient_id`;
  const json = (r) => ({
    id: r.id, type: r.type, activityDate: r.activity_date, followUpDate: r.follow_up_date, facility: r.facility,
    physician: r.physician, therapist: r.therapist, user: r.user_name, patientId: r.patient_id,
    patientName: r.patient_id ? `${cleanName(r.first)} ${cleanName(r.last)}` : null, patientNo: r.patient_no ?? null, note: r.note,
  });
  const load = (id, tenantId) => {
    const r = db.prepare(`${SELECT} WHERE a.id = ? AND a.tenant_id = ?`).get(id, tenantId);
    if (!r) throw new HttpError(404, 'Activity not found');
    return json(r);
  };

  function fields(b, user) {
    if (!CRM_TYPES.includes(b.type)) throw new HttpError(400, `Activity type must be one of ${CRM_TYPES.join(', ')}`);
    if (!DATE.test(b.activityDate ?? '')) throw new HttpError(400, 'Activity date is required (YYYY-MM-DD)');
    if (b.followUpDate && !DATE.test(b.followUpDate)) throw new HttpError(400, 'Follow-up date must be YYYY-MM-DD');
    if (b.followUpDate && b.followUpDate < b.activityDate) throw new HttpError(400, 'Follow-up date is before the activity date');
    if (b.patientId && !db.prepare('SELECT 1 FROM patients WHERE Id = ? AND TENANT = ?').get(b.patientId, user.tenantId)) {
      throw new HttpError(400, 'The patient is not in this clinic');
    }
    const f = { type: b.type, activity_date: b.activityDate, follow_up_date: b.followUpDate || null, facility: text(b.facility, 80),
      physician: text(b.physician, 80), therapist: text(b.therapist, 80), user_name: text(b.user, 80) ?? user.name ?? user.email,
      patient_id: b.patientId || null, note: text(b.note, 1000) };
    if (!f.facility && !f.physician && !f.therapist && !f.patient_id) throw new HttpError(400, 'Name a facility, physician, therapist or patient');
    return f;
  }

  app.get('/api/crm/activities', requirePermission('patients.read'), route((req, res) => {
    audit(res, { resourceType: 'CrmActivity', action: 'search' });
    return db.prepare(`${SELECT} WHERE a.tenant_id = ? ORDER BY a.id DESC`).all(req.user.tenantId).map(json);
  }));

  app.get('/api/crm/options', requirePermission('patients.read'), route((req) => {
    const used = (col) => db.prepare(`SELECT DISTINCT ${col} AS v FROM crm_activities WHERE tenant_id = ? AND ${col} IS NOT NULL ORDER BY 1`)
      .all(req.user.tenantId).map((r) => r.v);
    return { types: CRM_TYPES, facilities: used('facility'), physicians: used('physician'), therapists: used('therapist'), users: used('user_name'), me: req.user.name };
  }));

  app.post('/api/crm/activities', requirePermission('patients.write'), route((req, res) => {
    const f = fields(req.body ?? {}, req.user);
    const ts = new Date().toISOString();
    const r = db.prepare(
      `INSERT INTO crm_activities (tenant_id, ${Object.keys(f).join(', ')}, created_at, created_by, updated_at)
       VALUES (?, ${Object.keys(f).map(() => '?').join(', ')}, ?, ?, ?)`,
    ).run(req.user.tenantId, ...Object.values(f), ts, req.user.email, ts);
    audit(res, { resourceType: 'CrmActivity', action: 'create', resourceId: String(r.lastInsertRowid), patientId: f.patient_id });
    return load(r.lastInsertRowid, req.user.tenantId);
  }));

  app.post('/api/crm/activities/:id', requirePermission('patients.write'), route((req, res) => {
    const current = load(Number(req.params.id), req.user.tenantId);
    const f = fields({ ...current, ...req.body }, req.user);
    db.prepare(`UPDATE crm_activities SET ${Object.keys(f).map((k) => `${k} = ?`).join(', ')}, updated_at = ? WHERE id = ?`)
      .run(...Object.values(f), new Date().toISOString(), current.id);
    audit(res, { resourceType: 'CrmActivity', action: 'update', resourceId: String(current.id), patientId: f.patient_id });
    return load(current.id, req.user.tenantId);
  }));

  app.delete('/api/crm/activities/:id', requirePermission('patients.write'), route((req, res) => {
    const current = load(Number(req.params.id), req.user.tenantId);
    db.prepare('DELETE FROM crm_activities WHERE id = ?').run(current.id);
    audit(res, { resourceType: 'CrmActivity', action: 'delete', resourceId: String(current.id), patientId: current.patientId });
    return { deleted: current.id };
  }));
}
