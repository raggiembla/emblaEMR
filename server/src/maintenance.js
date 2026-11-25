// Maintenance lists (Nymbl mock-up, 25.11.2026): one generic editor for master-data lists. Each list declares its
// fields; records are validated against them, and every create, edit and delete is kept in an audit history.
// View: billing.read (CPO, billing); change: billing.write (billing).
import { audit } from './audit.js';
import { requirePermission } from './auth.js';

const LISTS = {
  'ar-adjustments': {
    title: 'AR Adjustments', group: 'Billing', nameLabel: 'Adjustment name',
    help: 'G/L account numbers are Business Central\'s chart of accounts: in the BC option the adjustment is posted in BC. They follow the same format as the Payment Type accounts.',
    fields: [
      { key: 'operation', label: 'Operation', type: 'select', options: ['Add', 'Subtract'], required: true },
      { key: 'depositCalc', label: 'Deposit calculations?', type: 'bool' },
      { key: 'glAccount', label: 'G/L account (Business Central)', type: 'text', pattern: '^[0-9]{4}(-(&b&|&dt&|[A-Z0-9]{1,6}))*$', patternHelp: 'like 4930-&b&-&dt&' },
    ],
  },
  'claim-statuses': {
    title: 'Claim Statuses', group: 'Billing', nameLabel: 'Status name',
    fields: [
      { key: 'final', label: 'Final status (claim closed)?', type: 'bool' },
      { key: 'color', label: 'Colour', type: 'select', options: ['Blue', 'Amber', 'Green', 'Red', 'Grey'], required: true },
    ],
  },
  'era-reason-codes': {
    title: 'ERA Reason Codes', group: 'Billing', nameLabel: 'Code',
    help: 'Claim adjustment reason codes from the payer\'s remittance (835/ERA): what the billing team does with each.',
    fields: [
      { key: 'group', label: 'Group', type: 'select', options: ['CO', 'PR', 'OA', 'PI'], required: true },
      { key: 'description', label: 'Description', type: 'text', required: true },
      { key: 'action', label: 'Action', type: 'select', options: ['Adjust', 'Adjust (contractual)', 'Patient responsibility', 'Rework and resubmit', 'Appeal with LMN', 'Bill secondary payer'], required: true },
    ],
  },
  'device-types': {
    title: 'Device Types', group: 'Billing', nameLabel: 'Device type',
    help: 'The code fills the &dt& placeholder in G/L accounts.',
    fields: [
      { key: 'code', label: 'Code (&dt&)', type: 'text', required: true, pattern: '^[A-Z]{2,4}$', patternHelp: '2–4 capital letters' },
      { key: 'glSuffix', label: 'G/L account name', type: 'text' },
    ],
  },
};

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export function registerMaintenanceRoutes(app, db) {
  const route = (handler) => (req, res) => {
    try {
      res.status(req.method === 'POST' ? 201 : 200).json(handler(req, res));
    } catch (e) {
      if (!(e instanceof HttpError)) console.error(e);
      res.status(e.status ?? 500).json({ error: e.message });
    }
  };
  const listOf = (key) => {
    const l = LISTS[key];
    if (!l) throw new HttpError(404, 'Unknown list');
    return l;
  };
  const json = (r) => ({ id: r.id, name: r.name, active: !!r.active, ...JSON.parse(r.fields), updatedAt: r.updated_at });
  const load = (list, id) => {
    const r = db.prepare('SELECT * FROM master_data WHERE list = ? AND id = ?').get(list, id);
    if (!r) throw new HttpError(404, 'Record not found');
    return r;
  };

  /** Checks a record against the list's fields. */
  function validate(l, b) {
    const name = typeof b.name === 'string' ? b.name.trim() : '';
    if (!name) throw new HttpError(400, `${l.nameLabel} is required`);
    if (name.length > 80) throw new HttpError(400, `${l.nameLabel} is too long`);
    const fields = {};
    for (const f of l.fields) {
      let v = b[f.key];
      if (f.type === 'bool') v = !!v;
      else {
        v = typeof v === 'string' ? v.trim() : '';
        if (f.required && !v) throw new HttpError(400, `${f.label} is required`);
        if (v && f.type === 'select' && !f.options.includes(v)) throw new HttpError(400, `${f.label} must be one of ${f.options.join(', ')}`);
        if (v && f.pattern && !new RegExp(f.pattern).test(v)) throw new HttpError(400, `${f.label} is not valid (${f.patternHelp})`);
        if (v.length > 200) throw new HttpError(400, `${f.label} is too long`);
      }
      fields[f.key] = v;
    }
    return { name, fields, active: b.active === undefined ? true : !!b.active };
  }

  const history = (recordId, list, actor, action, changes) =>
    db.prepare('INSERT INTO master_data_history (record_id, list, at, actor, action, changes) VALUES (?, ?, ?, ?, ?, ?)')
      .run(recordId, list, new Date().toISOString(), actor, action, JSON.stringify(changes));

  app.get('/api/maintenance', requirePermission('billing.read'), route(() =>
    Object.entries(LISTS).map(([key, l]) => ({ key, title: l.title, group: l.group }))));

  app.get('/api/maintenance/:list', requirePermission('billing.read'), route((req, res) => {
    const l = listOf(req.params.list);
    audit(res, { resourceType: 'Maintenance', action: 'search', resourceId: req.params.list });
    const rows = db.prepare('SELECT * FROM master_data WHERE list = ? ORDER BY name COLLATE NOCASE').all(req.params.list).map(json);
    return { key: req.params.list, ...l, rows };
  }));

  app.get('/api/maintenance/:list/:id/history', requirePermission('billing.read'), route((req) => {
    load(req.params.list, Number(req.params.id));
    return db.prepare('SELECT at, actor, action, changes FROM master_data_history WHERE list = ? AND record_id = ? ORDER BY id DESC')
      .all(req.params.list, Number(req.params.id)).map((h) => ({ ...h, changes: JSON.parse(h.changes) }));
  }));

  app.post('/api/maintenance/:list', requirePermission('billing.write'), route((req, res) => {
    const l = listOf(req.params.list);
    const v = validate(l, req.body ?? {});
    if (db.prepare('SELECT 1 FROM master_data WHERE list = ? AND name = ?').get(req.params.list, v.name)) throw new HttpError(409, `${v.name} already exists`);
    const ts = new Date().toISOString();
    const r = db.prepare('INSERT INTO master_data (list, name, fields, active, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(req.params.list, v.name, JSON.stringify(v.fields), v.active ? 1 : 0, ts, ts);
    history(r.lastInsertRowid, req.params.list, req.user.email, 'create', { name: v.name, ...v.fields, active: v.active });
    audit(res, { resourceType: 'Maintenance', action: 'create', resourceId: `${req.params.list}/${r.lastInsertRowid}` });
    return json(load(req.params.list, r.lastInsertRowid));
  }));

  app.post('/api/maintenance/:list/:id', requirePermission('billing.write'), route((req, res) => {
    const l = listOf(req.params.list);
    const current = load(req.params.list, Number(req.params.id));
    const before = json(current);
    const v = validate(l, { ...before, ...req.body });
    if (v.name !== current.name && db.prepare('SELECT 1 FROM master_data WHERE list = ? AND name = ?').get(req.params.list, v.name)) {
      throw new HttpError(409, `${v.name} already exists`);
    }
    // Only what changed goes into the history: field → [before, after].
    const after = { name: v.name, ...v.fields, active: v.active };
    const changes = Object.fromEntries(Object.entries(after).filter(([k, val]) => before[k] !== val).map(([k, val]) => [k, [before[k] ?? null, val]]));
    if (!Object.keys(changes).length) return before;
    db.prepare('UPDATE master_data SET name = ?, fields = ?, active = ?, updated_at = ? WHERE id = ?')
      .run(v.name, JSON.stringify(v.fields), v.active ? 1 : 0, new Date().toISOString(), current.id);
    history(current.id, req.params.list, req.user.email, 'update', changes);
    audit(res, { resourceType: 'Maintenance', action: 'update', resourceId: `${req.params.list}/${current.id}` });
    return json(load(req.params.list, current.id));
  }));

  app.delete('/api/maintenance/:list/:id', requirePermission('billing.write'), route((req, res) => {
    listOf(req.params.list);
    const current = load(req.params.list, Number(req.params.id));
    db.prepare('DELETE FROM master_data WHERE id = ?').run(current.id);
    history(current.id, req.params.list, req.user.email, 'delete', { name: current.name });
    audit(res, { resourceType: 'Maintenance', action: 'delete', resourceId: `${req.params.list}/${current.id}` });
    return { deleted: current.id };
  }));
}
