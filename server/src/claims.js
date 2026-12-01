// Billing → Claims (Nymbl mock-up, 25.11.2026). The claims work list: one claim per delivered prescription.
// View: billing.read (CPO, billing). Change: billing.write (billing). The claim is the EMR's work item toward the payer;
// the receivable itself (job, insurer's share, invoices) lives in Business Central, shown per claim.
import { audit } from './audit.js';
import { requirePermission } from './auth.js';
import { CLAIM_STATUSES } from './schema.js';
import { cleanName } from './op.js';

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const DAY = 86400000;
const days = (iso) => (iso ? Math.floor((Date.now() - Date.parse(iso)) / DAY) : null);

export function registerClaimRoutes(app, db, integration) {
  const route = (handler) => (req, res) => {
    try {
      res.status(req.method === 'POST' ? 201 : 200).json(handler(req, res));
    } catch (e) {
      if (!(e instanceof HttpError)) console.error(e);
      res.status(e.status ?? 500).json({ error: e.message });
    }
  };

  const SELECT = `SELECT c.*, p.FIRST AS first, p.LAST AS last, p.BIRTHDATE AS birth_date, d.patient_no,
      o.order_no, o.side, o.order_type,
      (SELECT ci.name FROM order_items oi JOIN catalog_items ci ON ci.item_no = oi.item_no WHERE oi.order_id = o.id ORDER BY oi.id LIMIT 1) AS device,
      (SELECT bc_no FROM bc_links l WHERE l.entity = 'order' AND l.local_id = o.id) AS job_no,
      (SELECT COUNT(*) FROM integration_outbox m WHERE m.order_id = o.id AND m.status = 'failed') AS bc_failed,
      (SELECT COUNT(*) FROM integration_outbox m WHERE m.order_id = o.id AND m.status = 'pending') AS bc_pending,
      EXISTS (SELECT 1 FROM order_events e WHERE e.order_id = o.id AND e.type = 'erp' AND e.note LIKE '%invoiced in Business Central%') AS bc_invoiced
    FROM claims c
    JOIN orders o ON o.id = c.order_id
    JOIN patients p ON p.Id = c.patient_id
    LEFT JOIN patient_details d ON d.patient_id = c.patient_id`;

  const json = (r, branch) => ({
    id: r.id,
    orderId: r.order_id,
    rxNo: r.order_no,
    patientId: r.patient_id,
    patientNo: r.patient_no ?? null,
    patientName: `${cleanName(r.last)}, ${cleanName(r.first)}`,
    birthDate: r.birth_date,
    device: [r.device, r.side].filter(Boolean).join(' '),
    payer: r.payer,
    dateOfService: r.date_of_service,
    branch,
    status: r.status,
    total: r.total,
    balance: r.status === 'written_off' ? 0 : Math.round((r.total - r.paid) * 100) / 100,
    submissionAging: r.submitted_at && r.status !== 'paid' ? days(r.submitted_at) : null,
    lastPaymentAging: days(r.last_payment_at),
    statusAging: days(r.status_at),
    followUp: !!r.follow_up,
    user: r.assigned_to,
    bc: {
      jobNo: r.job_no,
      state: r.bc_failed ? 'failed' : r.bc_pending ? 'pending' : r.bc_invoiced ? 'invoiced' : r.job_no ? 'open' : 'none',
    },
    // For the patient search box: patient #, names and DOB as MMDDYYYY. Never the SSN: it doesn't leave the server.
    searchKeys: [r.patient_no, cleanName(r.first), cleanName(r.last), r.birth_date?.replace(/^(\d{4})-(\d{2})-(\d{2})$/, '$2$3$1')]
      .filter(Boolean).map(String),
  });

  app.get('/api/claims', requirePermission('billing.read'), route((req, res) => {
    audit(res, { resourceType: 'Claim', action: 'search' });
    return db.prepare(`${SELECT} WHERE c.tenant_id = ? ORDER BY c.id DESC`).all(req.user.tenantId).map((r) => json(r, req.user.tenantName));
  }));

  // Bulk actions on selected claims, like Nymbl's buttons: Update Status, Send Claim File (→ submitted),
  // Write Off Claims, and Follow Up on/off.
  app.post('/api/claims/bulk', requirePermission('billing.write'), route((req, res) => {
    const { ids, action, status, followUp } = req.body ?? {};
    if (!Array.isArray(ids) || !ids.length || ids.length > 500) throw new HttpError(400, 'Select one or more claims');
    const target = { status, submit: 'submitted', writeOff: 'written_off' }[action];
    if (action !== 'followUp' && !CLAIM_STATUSES.includes(target)) throw new HttpError(400, `Unknown action or status: ${action} ${status ?? ''}`);
    const now = new Date().toISOString();
    const own = db.prepare('SELECT * FROM claims WHERE id = ? AND tenant_id = ?');
    let changed = 0;
    db.exec('BEGIN');
    try {
      for (const id of ids) {
        const c = own.get(Number(id), req.user.tenantId);
        if (!c) throw new HttpError(404, `Claim ${id} not found`);
        if (action === 'followUp') {
          db.prepare('UPDATE claims SET follow_up = ? WHERE id = ?').run(followUp ? 1 : 0, c.id);
        } else if (c.status !== target) {
          db.prepare(
            `UPDATE claims SET status = ?, status_at = ?,
               submitted_at = CASE WHEN ? = 'submitted' AND submitted_at IS NULL THEN ? ELSE submitted_at END,
               paid = CASE WHEN ? = 'paid' THEN total ELSE paid END,
               last_payment_at = CASE WHEN ? = 'paid' THEN ? ELSE last_payment_at END
             WHERE id = ?`,
          ).run(target, now, target, now, target, target, now, c.id);
          // Jakob's spec: a paid claim → CreatesCustomerPayment in BC, in the same transaction (outbox).
          if (target === 'paid') integration?.claimPaid(c);
        }
        changed++;
        audit(res, { resourceType: 'Claim', action: 'update', resourceId: String(c.id), patientId: c.patient_id });
      }
      db.exec('COMMIT');
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }
    return { changed };
  }));
}
