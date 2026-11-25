import { useMemo, useState } from 'react';
import { Link } from 'react-router';
import { postJson, useApi } from '../api';
import { Status } from '../components';
import { money } from '../format';
import { useSession } from '../session';

// Nymbl mock-up: Billing → Claims. One claim per delivered prescription, toward the payer. The money side lives in
// Business Central (job, insurer's share, invoices, UC-04): the last column shows it per claim.

interface Claim {
  id: number;
  orderId: string;
  rxNo: string;
  patientId: string;
  patientNo: number | null;
  patientName: string;
  birthDate: string;
  device: string;
  payer: string;
  dateOfService: string;
  branch: string;
  status: ClaimStatus;
  total: number;
  balance: number;
  submissionAging: number | null;
  lastPaymentAging: number | null;
  statusAging: number | null;
  followUp: boolean;
  user: string | null;
  bc: { jobNo: string | null; state: 'none' | 'pending' | 'open' | 'failed' | 'invoiced' };
  searchKeys: string[];
}
type ClaimStatus = 'new' | 'submitted' | 'paid' | 'denied' | 'written_off';

const STATUS_LABEL: Record<ClaimStatus, string> = {
  new: 'New Claim', submitted: 'Submitted', paid: 'Paid', denied: 'Denied', written_off: 'Written Off',
};
const BC_LABEL: Record<Claim['bc']['state'], string> = {
  none: 'Not sent (region)', pending: 'Sending…', open: 'Job open', failed: 'Needs attention', invoiced: 'Invoiced',
};
const PAGE = 25;
const usDate = (iso: string) => iso.replace(/^(\d{4})-(\d{2})-(\d{2})$/, '$2/$3/$1');

function exportCsv(rows: Claim[]) {
  const header = ['Claim ID', 'Patient #', 'Patient', 'Rx', 'Device', 'Resp payer', 'Date of service', 'Branch', 'Status', 'Total',
    'Balance', 'Submission aging (days)', 'Last payment aging (days)', 'Claim status aging (days)', 'User', 'BC job', 'BC state'];
  const cells = (c: Claim) => [c.id, c.patientNo ?? '', c.patientName, c.rxNo, c.device, c.payer, usDate(c.dateOfService), c.branch,
    STATUS_LABEL[c.status], c.total, c.balance, c.submissionAging ?? '', c.lastPaymentAging ?? '', c.statusAging ?? '', c.user ?? '',
    c.bc.jobNo ?? '', BC_LABEL[c.bc.state]];
  const csv = [header, ...rows.map(cells)].map((r) => r.map((v) => `"${String(v).replace(/"/g, '""')}"`).join(',')).join('\r\n');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
  a.download = `claims-${new Date().toISOString().slice(0, 10)}.csv`;
  a.click();
  URL.revokeObjectURL(a.href);
}

export default function Claims() {
  const { can } = useSession();
  const canEdit = can('billing.write');
  const claims = useApi<Claim[]>('/claims');
  const [f, setF] = useState({ patient: '', user: '', from: '', to: '', payer: '', status: 'new', unresolved: false, followUp: false, claimId: '', rxId: '' });
  const [applied, setApplied] = useState(f);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [page, setPage] = useState(1);
  const [newStatus, setNewStatus] = useState<ClaimStatus>('submitted');
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const all = useMemo(() => claims.data ?? [], [claims.data]);
  const payers = useMemo(() => [...new Set(all.map((c) => c.payer))].sort(), [all]);
  const users = useMemo(() => [...new Set(all.map((c) => c.user).filter((u): u is string => !!u))].sort(), [all]);
  const rows = useMemo(() => {
    const q = applied.patient.trim().toLowerCase();
    return all.filter((c) =>
      (!q || c.searchKeys.some((k) => k.toLowerCase().includes(q)) || c.patientName.toLowerCase().includes(q))
      && (!applied.user || c.user === applied.user)
      && (!applied.from || c.dateOfService >= applied.from)
      && (!applied.to || c.dateOfService <= applied.to)
      && (!applied.payer || c.payer === applied.payer)
      && (!applied.status || c.status === applied.status)
      && (!applied.unresolved || (c.status !== 'paid' && c.status !== 'written_off'))
      && (!applied.followUp || c.followUp)
      && (!applied.claimId || String(c.id) === applied.claimId.trim())
      && (!applied.rxId || c.rxNo.toLowerCase().includes(applied.rxId.trim().toLowerCase())));
  }, [all, applied]);
  const pages = Math.max(1, Math.ceil(rows.length / PAGE));
  const current = Math.min(page, pages);
  const shown = rows.slice((current - 1) * PAGE, current * PAGE);
  const picked = rows.filter((c) => selected.has(c.id));

  const toggle = (id: number) => setSelected((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const allShown = shown.length > 0 && shown.every((c) => selected.has(c.id));
  const toggleAll = () => setSelected((s) => {
    const n = new Set(s);
    for (const c of shown) { if (allShown) n.delete(c.id); else n.add(c.id); }
    return n;
  });

  async function bulk(action: string, extra: Record<string, unknown>, label: string) {
    if (!picked.length) { setMessage({ ok: false, text: 'Select one or more claims first.' }); return; }
    if (action === 'writeOff' && !confirm(`Write off ${picked.length} claim(s)? Their balance goes to 0.`)) return;
    setBusy(true);
    setMessage(null);
    try {
      const r = await postJson<{ changed: number }>('/claims/bulk', { ids: picked.map((c) => c.id), action, ...extra });
      setMessage({ ok: true, text: `${label}: ${r.changed} claim(s).` });
      setSelected(new Set());
      claims.reload();
    } catch (e) {
      setMessage({ ok: false, text: (e as Error).message });
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <h1 className="page-title">Billing <small>Claims</small></h1>
      <div className="crumbs">
        <span className="crumb-home">⌂ {all[0]?.branch ?? 'Clinic'}</span>
        <span className="muted">›</span><span className="muted">Billing</span>
        <span className="muted">›</span><span>Claims</span>
      </div>

      <form className="card claim-filters" onSubmit={(e) => { e.preventDefault(); setApplied(f); setPage(1); setSelected(new Set()); }}>
        <label className="span2">Patient
          <input value={f.patient} onChange={(e) => setF({ ...f, patient: e.target.value })} placeholder="SEARCH PATIENT BY NAME, ID OR DOB (MMDDYYYY)" />
        </label>
        <label>Billing branch
          <select disabled><option>{all[0]?.branch ?? 'All branches'}</option></select>
        </label>
        <label>User
          <select value={f.user} onChange={(e) => setF({ ...f, user: e.target.value })}>
            <option value="">All users</option>
            {users.map((u) => <option key={u}>{u}</option>)}
          </select>
        </label>
        <label>Date of service between
          <input type="date" value={f.from} onChange={(e) => setF({ ...f, from: e.target.value })} />
        </label>
        <label>And
          <input type="date" value={f.to} onChange={(e) => setF({ ...f, to: e.target.value })} />
        </label>
        <label className="span2">Insurance company
          <select value={f.payer} onChange={(e) => setF({ ...f, payer: e.target.value })}>
            <option value="">All insurance companies</option>
            {payers.map((p) => <option key={p}>{p}</option>)}
          </select>
        </label>
        <label className="span2">Status
          <select value={f.status} onChange={(e) => setF({ ...f, status: e.target.value })}>
            <option value="">All statuses</option>
            {(Object.keys(STATUS_LABEL) as ClaimStatus[]).map((s) => <option key={s} value={s}>{STATUS_LABEL[s]}</option>)}
          </select>
        </label>
        <label className="check">Unresolved
          <input type="checkbox" checked={f.unresolved} onChange={(e) => setF({ ...f, unresolved: e.target.checked })} />
        </label>
        <label className="check">Follow up
          <input type="checkbox" checked={f.followUp} onChange={(e) => setF({ ...f, followUp: e.target.checked })} />
        </label>
        <label>Matches found
          <input readOnly value={claims.data ? rows.length : ''} />
        </label>
        <label>Claim ID
          <input value={f.claimId} onChange={(e) => setF({ ...f, claimId: e.target.value })} inputMode="numeric" />
        </label>
        <label>Rx ID
          <input value={f.rxId} onChange={(e) => setF({ ...f, rxId: e.target.value })} />
        </label>
        <div className="claim-search"><button>⌕ Search</button></div>
      </form>

      <div className="claim-actions">
        <button className="btn-green" onClick={() => exportCsv(rows)}>Export to Excel</button>
        {canEdit && (
          <>
            <span className="claim-status-pick">
              <select value={newStatus} onChange={(e) => setNewStatus(e.target.value as ClaimStatus)} aria-label="New status">
                {(Object.keys(STATUS_LABEL) as ClaimStatus[]).map((s) => <option key={s} value={s}>{STATUS_LABEL[s]}</option>)}
              </select>
              <button className="btn-amber" disabled={busy} onClick={() => bulk('status', { status: newStatus }, `Status set to ${STATUS_LABEL[newStatus]}`)}>Update Status</button>
            </span>
            <button className="btn-amber" disabled title="Not in the mock-up yet">Reassign Claim</button>
          </>
        )}
        <button className="btn-teal" onClick={() => window.print()}>Print Invoice</button>
        {canEdit && (
          <>
            <button className="btn-blue" disabled={busy} onClick={() => bulk('submit', {}, 'Claim file sent; marked Submitted')}>Send Claim File</button>
            <button className="btn-blue" disabled={busy} onClick={() => bulk('followUp', { followUp: true }, 'Marked for follow up')}>Follow Up</button>
            <button className="btn-slate" disabled={busy} onClick={() => bulk('writeOff', {}, 'Written off')}>Write Off Claims</button>
          </>
        )}
      </div>
      {message && <p className={message.ok ? 'ok-msg' : 'error'}>{message.text}</p>}
      {!canEdit && <p className="muted small">Viewing only: changing claims needs the billing role.</p>}

      <Status {...claims} />
      {claims.data && (
        <>
          <div className="page-links">
            {Array.from({ length: pages }, (_, i) => i + 1).map((n) => (
              <button key={n} className={`link${n === current ? ' current' : ''}`} onClick={() => setPage(n)}>{n}</button>
            ))}
            {current < pages && <button className="link" onClick={() => setPage(current + 1)}>Next</button>}
          </div>
          <div className="table-scroll">
            <table className="grid claim-table">
              <thead>
                <tr>
                  <th><input type="checkbox" checked={allShown} onChange={toggleAll} aria-label="Select all on this page" /></th>
                  <th>Claim ID</th><th>Patient/Prescription</th><th>Resp payer</th><th>Date of service</th><th>Claim billing branch</th>
                  <th>Status</th><th className="num">Total</th><th className="num">Balance</th><th className="num">Submission aging (days)</th>
                  <th className="num">Last payment aging (days)</th><th className="num">Claim status aging (days)</th><th>User</th>
                  <th>Business Central</th>
                </tr>
              </thead>
              <tbody>
                {shown.map((c) => (
                  <tr key={c.id} className={selected.has(c.id) ? 'selected' : undefined}>
                    <td><input type="checkbox" checked={selected.has(c.id)} onChange={() => toggle(c.id)} aria-label={`Select claim ${c.id}`} /></td>
                    <td className="claim-id">{c.id}{c.followUp && <span className="followup" title="Follow up">⚑</span>}</td>
                    <td>
                      <Link to={`/patients/${c.patientId}`}># {c.patientNo ?? '—'} {c.patientName}</Link>{' '}
                      <Link to={`/orders/${c.orderId}`} className="small">({c.rxNo}{c.device ? ` · ${c.device}` : ''})</Link>
                    </td>
                    <td>{c.payer}</td>
                    <td>{usDate(c.dateOfService)}</td>
                    <td>{c.branch}</td>
                    <td><span className={`claim-status claim-${c.status}`}>{STATUS_LABEL[c.status]}</span></td>
                    <td className="num">{money(c.total)}</td>
                    <td className="num">{money(c.balance)}</td>
                    <td className="num">{c.submissionAging ?? ''}</td>
                    <td className="num">{c.lastPaymentAging ?? ''}</td>
                    <td className="num">{c.statusAging ?? ''}</td>
                    <td className="small">{c.user ?? '—'}</td>
                    <td className={`small bc-${c.bc.state}`}>{c.bc.jobNo && <span className="mono">{c.bc.jobNo} </span>}{BC_LABEL[c.bc.state]}</td>
                  </tr>
                ))}
                {!shown.length && <tr><td colSpan={14} className="muted">No claims match. Claims appear when a prescription is delivered.</td></tr>}
              </tbody>
            </table>
          </div>
          <p className="muted small">Totals: {money(rows.reduce((s, c) => s + c.total, 0))} billed · {money(rows.reduce((s, c) => s + c.balance, 0))} outstanding</p>
        </>
      )}
    </>
  );
}
