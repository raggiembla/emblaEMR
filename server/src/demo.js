// Demo reset (3.12.2026): the "Reset demo" button next to the Demo switch. Simulation only.
// Removes what was made while trying the system since DEMO_SINCE (default 1.12.2026): this clinic's prescriptions and
// everything on them in the EMR, and in BC the jobs, purchase requests/orders and items made from Profisee (BC first,
// through the gateway). Both sides back up their database first. Keeps older data, payers, the catalog, the audit log.
import fs from 'node:fs';
import path from 'node:path';
import { audit } from './audit.js';
import { requirePermission } from './auth.js';
import { dbPathFor } from './db.js';
import { callBc } from './integration.js';
import { REGION_ID } from './region.js';

const SINCE = process.env.DEMO_SINCE ?? '2026-12-01';

export function registerDemoRoutes(app, db) {
  app.post('/api/demo/reset', requirePermission('orders.write'), async (req, res) => {
    audit(res, { action: 'demo-reset', resourceType: 'Order' });
    try {
      // 1. Business Central (if it fails, nothing is removed here and the EMR still matches BC).
      const bc = await callBc('POST', '/purchasing/demo/reset', { since: SINCE });

      // 2. The EMR: this clinic's prescriptions since SINCE.
      const dir = path.join(path.dirname(dbPathFor(REGION_ID)), 'backups');
      fs.mkdirSync(dir, { recursive: true });
      const backup = path.join(dir, `emr-before-demo-reset-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.db`);
      db.exec(`VACUUM INTO '${backup.replace(/'/g, "''")}'`);
      const orders = db.prepare('SELECT id, order_no FROM orders WHERE created_at >= ? AND tenant_id = ?').all(SINCE, req.user.tenantId);
      const ids = orders.map((o) => o.id);
      const inIds = `(${ids.map(() => '?').join(',') || "''"})`;
      db.exec('BEGIN');
      try {
        db.prepare(`DELETE FROM order_item_serials WHERE order_item_id IN (SELECT id FROM order_items WHERE order_id IN ${inIds})`).run(...ids);
        for (const t of ['order_items', 'order_events', 'order_measurements', 'integration_outbox', 'appointments', 'claims', 'lmn_evaluations', 'purchase_order_lines']) {
          db.prepare(`DELETE FROM ${t} WHERE order_id IN ${inIds}`).run(...ids);
        }
        db.prepare(`DELETE FROM bc_links WHERE entity = 'order' AND local_id IN ${inIds}`).run(...ids);
        db.prepare(`DELETE FROM orders WHERE id IN ${inIds}`).run(...ids);
        db.exec('COMMIT');
      } catch (e) {
        db.exec('ROLLBACK');
        throw e;
      }
      console.log(`Demo reset since ${SINCE}: ${orders.length} prescription(s); backup ${backup}`);
      res.json({ since: SINCE, prescriptions: orders.map((o) => o.order_no), bc, backup });
    } catch (e) {
      console.error('Demo reset failed:', e.message);
      res.status(e.status && e.status < 600 ? 502 : 500).json({ error: `Demo reset failed: ${e.message}` });
    }
  });
}
