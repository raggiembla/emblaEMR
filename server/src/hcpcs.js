// HCPCS Tree (Nymbl mock-up Maintenance → Billing → HCPCS Tree, 30.11.2026). Folders group HCPCS codes the way the
// clinic picks them: by device (AFO, KAFO) or by amputation level (Knee Disarticulation → Knees (Exoskeletal)). A code
// can sit in several folders (a foot is used at every level) but only once in the same folder. Like Nymbl, the page
// edits a draft and saves the whole tree at once (Save Changes). Better than the screenshots: per code, the items in
// Business Central's item master that carry it, and the catalogue codes missing from the tree.
// View: billing.read; change: billing.write. Nothing goes to Business Central (BC owns the item → HCPCS link).
import { audit } from './audit.js';
import { requirePermission } from './auth.js';

const CODE = /^[A-Z][0-9]{4}$/;
const MAX_DEPTH = 8;

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export function registerHcpcsRoutes(app, db) {
  const route = (handler) => (req, res) => {
    try {
      res.json(handler(req, res));
    } catch (e) {
      if (!(e instanceof HttpError)) console.error(e);
      res.status(e.status ?? 500).json({ error: e.message });
    }
  };

  const read = () => {
    const rows = db.prepare('SELECT * FROM hcpcs_tree ORDER BY sort, id').all();
    const catalogue = {};
    for (const r of db.prepare("SELECT hcpcs, item_no AS itemNo, name FROM catalog_items WHERE hcpcs IS NOT NULL AND hcpcs <> '' AND kind = 'item' ORDER BY item_no").all()) {
      (catalogue[r.hcpcs] ??= []).push({ itemNo: r.itemNo, name: r.name });
    }
    const last = rows.reduce((a, r) => (!a || r.updated_at > a.updated_at ? r : a), null);
    return {
      nodes: rows.map((r) => ({ id: r.id, parentId: r.parent_id, kind: r.kind, name: r.name, code: r.code, description: r.description })),
      catalogue,
      updatedAt: last?.updated_at ?? null,
      updatedBy: last?.updated_by ?? null,
    };
  };

  app.get('/api/hcpcs-tree', requirePermission('billing.read'), route((req, res) => {
    audit(res, { resourceType: 'Maintenance', action: 'read', resourceId: 'hcpcs-tree' });
    return read();
  }));

  // Saves the whole tree. Body: { nodes: [{ id, parentId, kind, name | code + description }] } in display order;
  // new nodes have negative ids. Existing ids are kept, so the audit can tell what changed.
  app.post('/api/hcpcs-tree', requirePermission('billing.write'), route((req, res) => {
    const input = Array.isArray(req.body?.nodes) ? req.body.nodes : null;
    if (!input) throw new HttpError(400, 'nodes is required');
    if (input.length > 5000) throw new HttpError(400, 'The tree is too large');

    const byId = new Map();
    const order = [];
    for (const n of input) {
      const id = Number(n?.id);
      if (!Number.isInteger(id) || id === 0) throw new HttpError(400, 'Every node needs a whole-number id');
      if (byId.has(id)) throw new HttpError(400, `Node ${id} appears twice`);
      const parentId = n.parentId === null || n.parentId === undefined ? null : Number(n.parentId);
      let node;
      if (n.kind === 'folder') {
        const name = typeof n.name === 'string' ? n.name.trim() : '';
        if (!name || name.length > 80) throw new HttpError(400, 'A folder needs a name of at most 80 characters');
        node = { id, parentId, kind: 'folder', name, code: null, description: null };
      } else if (n.kind === 'code') {
        const code = typeof n.code === 'string' ? n.code.trim().toUpperCase() : '';
        if (!CODE.test(code)) throw new HttpError(400, `${code || 'A code'} is not an HCPCS code (a letter and four digits, like L1970)`);
        const description = typeof n.description === 'string' ? n.description.trim() : '';
        if (!description || description.length > 400) throw new HttpError(400, `${code} needs a description of at most 400 characters`);
        node = { id, parentId, kind: 'code', name: null, code, description };
      } else throw new HttpError(400, 'kind must be folder or code');
      byId.set(id, node);
      order.push(node);
    }

    const seen = new Set();
    for (const n of order) {
      if (n.parentId === null) {
        if (n.kind === 'code') throw new HttpError(400, `${n.code} must be inside a folder`);
      } else {
        const p = byId.get(n.parentId);
        if (!p) throw new HttpError(400, `Node ${n.id} is in a folder that is not in the tree`);
        if (p.kind !== 'folder') throw new HttpError(400, 'Only folders can hold other nodes');
      }
      const key = `${n.parentId}|${n.kind}|${(n.kind === 'folder' ? n.name : n.code).toLowerCase()}`;
      if (seen.has(key)) {
        throw new HttpError(409, n.kind === 'folder' ? `Two folders named ${n.name} in the same place` : `${n.code} is twice in the same folder`);
      }
      seen.add(key);
    }

    // Depth (parents are inserted first) and no folder inside itself.
    const depth = new Map();
    const depthOf = (n, path = new Set()) => {
      if (depth.has(n.id)) return depth.get(n.id);
      if (path.has(n.id)) throw new HttpError(400, 'A folder cannot be inside itself');
      path.add(n.id);
      const d = n.parentId === null ? 0 : depthOf(byId.get(n.parentId), path) + 1;
      if (d > MAX_DEPTH) throw new HttpError(400, `Folders go at most ${MAX_DEPTH} levels deep`);
      depth.set(n.id, d);
      return d;
    };
    order.forEach((n) => depthOf(n));

    // Sort = position among siblings, as sent.
    const sortOf = new Map();
    const counter = new Map();
    for (const n of order) {
      const c = counter.get(n.parentId) ?? 0;
      sortOf.set(n.id, c);
      counter.set(n.parentId, c + 1);
    }

    const before = new Map(db.prepare('SELECT * FROM hcpcs_tree').all().map((r) => [r.id, r]));
    const summary = { added: 0, changed: 0, removed: [...before.keys()].filter((id) => !byId.has(id)).length };
    const idMap = {};
    const ts = new Date().toISOString();
    const who = req.user.name ?? req.user.email;
    const withId = db.prepare('INSERT INTO hcpcs_tree (id, parent_id, kind, name, code, description, sort, updated_at, updated_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)');
    const auto = db.prepare('INSERT INTO hcpcs_tree (parent_id, kind, name, code, description, sort, updated_at, updated_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
    db.exec('BEGIN');
    try {
      db.exec('DELETE FROM hcpcs_tree');
      for (const n of [...order].sort((a, b) => depth.get(a.id) - depth.get(b.id))) {
        const parent = n.parentId === null ? null : idMap[n.parentId];
        const old = n.id > 0 ? before.get(n.id) : undefined;
        if (old) {
          const same = old.parent_id === parent && old.kind === n.kind && old.name === n.name && old.code === n.code
            && old.description === n.description && old.sort === sortOf.get(n.id);
          withId.run(n.id, parent, n.kind, n.name, n.code, n.description, sortOf.get(n.id),
            same ? old.updated_at : ts, same ? old.updated_by : who);
          if (!same) summary.changed++;
          idMap[n.id] = n.id;
        } else {
          idMap[n.id] = Number(auto.run(parent, n.kind, n.name, n.code, n.description, sortOf.get(n.id), ts, who).lastInsertRowid);
          summary.added++;
        }
      }
      db.exec('COMMIT');
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }
    audit(res, { resourceType: 'Maintenance', action: 'update', resourceId: 'hcpcs-tree' });
    return { ...read(), summary, idMap };
  }));
}
