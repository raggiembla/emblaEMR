// Patient screen (Nymbl mock-up "Patient Summary", 30.11.2026): one call with what Nymbl's patient page shows around
// the demographics: balances, prescriptions with progress and incomplete sections, purchase orders, item history,
// appointments and CRM counts. Most actions on this screen lead to Purchasing and Business Central, so every
// prescription and PO carries its BC state. Each part is only filled when the user's role may see it.
// The patient has already been checked against the user's clinic (server.js, /api/patients/:id middleware).
import { requirePermission, can } from './auth.js';
import { ORDER_STATUSES } from './schema.js';

const INSURANCE_SHARE = 0.8; // same placeholder as orders.js
const LABEL = { referral: 'Referral', evaluation: 'Evaluation', measurement: 'Measurement', fabrication: 'Fabrication', fitting: 'Fitting', delivered: 'Delivered', cancelled: 'Cancelled' };
const CLAIM_LABEL = { new: 'Ready to Bill', submitted: 'Waiting on Payment', paid: 'Zero Balance', denied: 'Denied', written_off: 'Written Off' };
const round = (n) => Math.round(n * 100) / 100;

export function registerPatientOverviewRoutes(app, db) {
  app.get('/api/patients/:id/overview', requirePermission('patients.read'), (req, res) => {
    const id = req.params.id;
    const tenant = req.user.tenantId;
    const latestObs = (code) => db.prepare(
      'SELECT VALUE AS value, UNITS AS units, DATE AS date FROM observations WHERE PATIENT = ? AND CODE = ? ORDER BY DATE DESC LIMIT 1',
    ).get(id, code) ?? null;
    const lastVisit = db.prepare('SELECT MAX(START) AS d FROM encounters WHERE PATIENT = ?').get(id)?.d ?? null;
    const referring = db.prepare(
      "SELECT physician FROM crm_activities WHERE patient_id = ? AND tenant_id = ? AND physician IS NOT NULL AND physician <> '' ORDER BY activity_date DESC LIMIT 1",
    ).get(id, tenant)?.physician ?? null;

    const out = {
      height: can(req, 'clinical.read') ? latestObs('8302-2') : null,
      weight: can(req, 'clinical.read') ? latestObs('29463-7') : null,
      lastVisit,
      referringPhysician: referring,
      balances: null,
      prescriptions: null,
      purchaseOrders: null,
      itemHistory: null,
      appointments: db.prepare(
        `SELECT id, start, type, status, provider FROM appointments WHERE patient_id = ? AND tenant_id = ? ORDER BY start DESC`,
      ).all(id, tenant),
      activityCount: db.prepare('SELECT COUNT(*) AS n FROM crm_activities WHERE patient_id = ? AND tenant_id = ?').get(id, tenant).n,
    };

    const claims = db.prepare('SELECT * FROM claims WHERE patient_id = ? AND tenant_id = ?').all(id, tenant);
    if (can(req, 'billing.read')) {
      // Estimates from the claims: the insurer pays its share first; the rest is the patient's. Patient credit and
      // collections live on the customer ledger, which is Business Central's in the BC option.
      let insurance = 0, patient = 0, paid = 0;
      for (const c of claims) {
        if (c.status === 'written_off') continue;
        const ins = c.payer === 'Self Pay' ? 0 : c.total * INSURANCE_SHARE;
        const insPaid = Math.min(c.paid, ins);
        if (c.status !== 'paid') insurance += ins - insPaid;
        patient += c.total - ins - (c.paid - insPaid);
        paid += c.paid;
      }
      out.balances = { insurance: round(insurance), patient: round(Math.max(patient, 0)), remaining: round(insurance + Math.max(patient, 0)), paid: round(paid) };
    }

    if (can(req, 'orders.read')) {
      const claimBy = new Map(claims.map((c) => [c.order_id, c]));
      const orders = db.prepare(
        `SELECT o.*,
                (SELECT c.name FROM order_items oi JOIN catalog_items c ON c.item_no = oi.item_no WHERE oi.order_id = o.id ORDER BY oi.id LIMIT 1) AS first_item,
                (SELECT COUNT(*) FROM order_items oi WHERE oi.order_id = o.id) AS item_count,
                (SELECT COUNT(*) FROM order_items oi JOIN catalog_items c ON c.item_no = oi.item_no WHERE oi.order_id = o.id AND (c.hcpcs IS NULL OR c.hcpcs = '')) AS no_hcpcs,
                (SELECT COUNT(*) FROM order_measurements m WHERE m.order_id = o.id) AS measurements,
                (SELECT GROUP_CONCAT(DISTINCT c.hcpcs) FROM order_items oi JOIN catalog_items c ON c.item_no = oi.item_no
                  WHERE oi.order_id = o.id AND c.hcpcs IS NOT NULL AND c.hcpcs <> '') AS hcpcs_list,
                (SELECT ROUND(SUM(oi.qty * oi.unit_price), 2) FROM order_items oi WHERE oi.order_id = o.id) AS total,
                (SELECT status FROM lmn_evaluations l WHERE l.order_id = o.id ORDER BY l.id DESC LIMIT 1) AS lmn,
                (SELECT MAX(at) FROM order_events e WHERE e.order_id = o.id AND e.type = 'status' AND e.status = 'delivered') AS delivered_at,
                (SELECT MIN(a.start) FROM appointments a WHERE a.order_id = o.id AND a.type = 'Delivery' AND a.status NOT IN ('cancelled', 'no_show')) AS delivery_at,
                (SELECT bc_no FROM bc_links l WHERE l.entity = 'order' AND l.local_id = o.id) AS job_no,
                (SELECT COUNT(*) FROM integration_outbox m WHERE m.order_id = o.id AND m.status = 'failed') AS bc_failed,
                (SELECT COUNT(*) FROM integration_outbox m WHERE m.order_id = o.id AND m.status = 'pending') AS bc_pending
         FROM orders o WHERE o.patient_id = ? AND o.tenant_id = ? ORDER BY o.created_at DESC`,
      ).all(id, tenant);
      out.prescriptions = orders.map((o) => {
        const claim = claimBy.get(o.id) ?? null;
        const step = ORDER_STATUSES.indexOf(o.status);
        const progress = o.status === 'cancelled' ? 0
          : claim ? { new: 85, submitted: 90, denied: 90, paid: 100, written_off: 100 }[claim.status]
            : Math.round(((step + 1) / ORDER_STATUSES.length) * 80);
        const passed = (s) => step >= ORDER_STATUSES.indexOf(s);
        const incomplete = [
          !o.diagnosis_code && 'Prescription Details',
          o.no_hcpcs > 0 && 'HCPCS Selection',
          o.lmn !== 'signed' && o.order_type === 'prosthesis' && 'Letter of Medical Necessity',
          passed('fabrication') && !o.measurements && 'Measurements',
          o.status !== 'delivered' && o.status !== 'cancelled' && 'Proof of Delivery',
          o.bc_failed > 0 && 'Business Central job',
        ].filter(Boolean);
        return {
          id: o.id,
          orderNo: o.order_no,
          name: [o.first_item, o.item_count > 1 ? `+${o.item_count - 1}` : null, o.side].filter(Boolean).join(' · ') || o.order_type,
          type: o.order_type,
          status: o.status,
          statusLabel: claim ? CLAIM_LABEL[claim.status] : LABEL[o.status] ?? o.status,
          progress,
          practitioner: o.practitioner,
          createdAt: o.created_at,
          deliveredAt: o.delivered_at,
          deliveryAt: o.delivery_at,
          total: o.total ?? 0,
          // The prescription's billing codes: Purchasing's New order suggests devices for them.
          hcpcs: o.hcpcs_list ? o.hcpcs_list.split(',') : [],
          claim: claim ? { id: claim.id, status: claim.status } : null,
          sentToBilling: !!claim && claim.status !== 'new',
          incomplete,
          bc: { jobNo: o.job_no, state: o.bc_failed ? 'failed' : o.bc_pending ? 'pending' : o.job_no ? 'open' : 'none' },
        };
      });

      out.purchaseOrders = db.prepare(
        `SELECT po.id, po.po_no AS poNo, po.date_ordered AS dateOrdered, po.created_at AS createdAt, po.manual_status AS manualStatus,
                po.bc_status AS bcStatus, po.bc_state AS bcState,
                COUNT(l.id) AS lines, ROUND(SUM(l.pur_price * l.qty), 2) AS total,
                GROUP_CONCAT(DISTINCT l.description) AS items, GROUP_CONCAT(DISTINCT l.bc_po_no) AS bcPoNos
         FROM purchase_orders po JOIN purchase_order_lines l ON l.po_id = po.id
         WHERE l.patient_id = ? AND po.tenant_id = ? GROUP BY po.id ORDER BY po.created_at DESC`,
      ).all(id, tenant);

      // Item history: what the patient has received, with serial numbers (posted to the BC job as usage).
      const serials = db.prepare('SELECT serial_no FROM order_item_serials WHERE order_item_id = ? ORDER BY unit');
      out.itemHistory = db.prepare(
        `SELECT oi.id, o.id AS orderId, o.order_no AS orderNo, oi.item_no AS itemNo, c.name, c.hcpcs, oi.qty,
                (SELECT MAX(at) FROM order_events e WHERE e.order_id = o.id AND e.type = 'status' AND e.status = 'delivered') AS deliveredAt,
                (SELECT bc_no FROM bc_links b WHERE b.entity = 'order' AND b.local_id = o.id) AS jobNo
         FROM order_items oi JOIN orders o ON o.id = oi.order_id JOIN catalog_items c ON c.item_no = oi.item_no
         WHERE o.patient_id = ? AND o.tenant_id = ? AND o.status = 'delivered' ORDER BY deliveredAt DESC, oi.id`,
      ).all(id, tenant).map((r) => ({ ...r, serials: serials.all(r.id).map((s) => s.serial_no) }));
    }
    res.json(out);
  });
}
