import { useEffect, useState } from 'react';
import { useApi } from './api';
import { bcPage, resourceNo } from './bc';
import { useSession } from './session';

// UC-07 Purchase request in BC (1.12.2026). What the EMR keeps of purchasing in the Business Central option: a button
// that opens BC's Purchase Request page for the job, and the statuses read back through GetPurchaseStatuses.
// No purchasing screens of its own.

export interface PurchaseStatus {
  jobNo: string; itemNo: string; itemDescription: string | null; qty: number; lineAmount: number; vendorNo: string | null;
  requestedDeliveryDate: string | null; orderDate: string | null; promisedDeliveryDate: string | null; deliveryDate: string | null;
  status: string; requestNo: string; poNo: string | null; reason: string | null; acute: boolean;
}

export function OrderInBcButton({ jobNo }: { jobNo: string }) {
  const { session, can } = useSession();
  if (!can('orders.write')) return null;
  return (
    <a className="pc-btn orange" href={bcPage('purchase-request.html', { job: jobNo, resource: resourceNo(session.user.name) })}
      target="_blank" rel="noreferrer" title={`Business Central's Purchase Request page for job ${jobNo}`}>
      🛒 Order in BC ↗
    </a>
  );
}

// UC-08: BC's Scan to Job page, for items taken from the clinic's shelf.
export function ScanToJobButton({ jobNo }: { jobNo: string }) {
  const { session, can } = useSession();
  if (!can('orders.write')) return null;
  return (
    <a className="pc-btn blue" href={bcPage('scan-to-job.html', { job: jobNo, resource: resourceNo(session.user.name) })}
      target="_blank" rel="noreferrer" title={`Business Central's Scan to Job page for job ${jobNo}: scan items from the shelf`}>
      ▥ Scan to job ↗
    </a>
  );
}

// BC's Clinic Purchasing workspace (Order history, Job summary, Received devices), replacing the rest of the Purchase Module.
export function PurchasingWorkspaceButton({ jobNo }: { jobNo: string }) {
  const { session, can } = useSession();
  if (!can('orders.write') && !can('billing.write')) return null;
  return (
    <a className="pc-btn" href={bcPage('purchasing.html', { job: jobNo, resource: resourceNo(session.user.name) })}
      target="_blank" rel="noreferrer" title={`Business Central's Clinic Purchasing for job ${jobNo}: order history, job summary, received devices`}>
      ☰ Orders &amp; devices ↗
    </a>
  );
}

// The patient screen's Purchasing tab (1.12.2026): BC's Clinic Purchasing pages shown inside the EMR, for one of the
// patient's BC jobs. The pages stay BC's (the selling point: no Purchase Module web app); the CPO just never leaves
// the patient. embed=1 hides BC's brand line so the frame fits under the EMR's own header.
export interface PurchasingJob { jobNo: string; label: string; delivered: boolean }

const PURCHASING_PAGES = [
  ['purchase-request.html', 'New order'],
  ['scan-to-job.html', 'Consume from stock'],
  ['purchasing.html#history', 'Order history'],
  ['purchasing.html#job', 'Job summary'],
  ['purchasing.html#devices', 'Received devices'],
] as const;

export function PurchasingFrame({ jobs }: { jobs: PurchasingJob[] }) {
  const { session } = useSession();
  const first = jobs.find((j) => !j.delivered) ?? jobs[0];
  const [jobNo, setJobNo] = useState(first?.jobNo ?? '');
  const [page, setPage] = useState<string>(first && !first.delivered ? 'purchase-request.html' : 'purchasing.html#history');
  if (!jobs.length) return <p className="muted">No prescription of this patient has a Business Central job yet, so there is nothing to purchase against.</p>;
  const job = jobs.some((j) => j.jobNo === jobNo) ? jobNo : first.jobNo;
  const [file, hash] = page.split('#');
  const src = bcPage(file, { job, resource: resourceNo(session.user.name), embed: '1' }) + (hash ? `#${hash}` : '');
  return (
    <div className="pf">
      <div className="pf-bar">
        <label>Prescription / BC job{' '}
          <select value={job} onChange={(e) => setJobNo(e.target.value)}>
            {jobs.map((j) => <option key={j.jobNo} value={j.jobNo}>{j.label} · {j.jobNo}{j.delivered ? ' (delivered)' : ''}</option>)}
          </select>
        </label>
        <span className="muted small">Start in</span>
        <select value={page} onChange={(e) => setPage(e.target.value)}>
          {PURCHASING_PAGES.map(([p, l]) => <option key={p} value={p}>{l}</option>)}
        </select>
        <a className="small" href={src.replace('embed=1', 'embed=0')} target="_blank" rel="noreferrer">Open in a new window ↗</a>
        <span className="pf-bc" title="These pages are Business Central's, not the EMR's">Business Central</span>
      </div>
      <iframe key={`${job}-${page}`} className="pf-frame" src={src} title={`Purchasing for BC job ${job}`} />
    </div>
  );
}

interface JobItem { itemNo: string; itemDescription: string; quantity: number; totalCost: number; source: string }

/** GetItemJobs, compact: how many items are on the BC job and what they cost. */
export function BcJobItems({ jobNo }: { jobNo: string }) {
  const { data } = useApi<JobItem[]>(`/integration/bc/itemJobs?jobNo=${encodeURIComponent(jobNo)}`);
  if (!data?.length) return null;
  const qty = data.reduce((s, e) => s + e.quantity, 0);
  const cost = data.reduce((s, e) => s + e.totalCost, 0);
  const scanned = data.filter((e) => e.source === 'Scan').length;
  return (
    <div className="small bc-purchases" title={data.map((e) => `${e.quantity} × ${e.itemNo} ${e.itemDescription} (${e.source})`).join('\n')}>
      On BC job: <span className="bc-ps">{qty} item{qty === 1 ? '' : 's'} · cost {cost.toLocaleString(undefined, { maximumFractionDigits: 0 })}</span>
      {scanned > 0 && <span className="bc-ps">{scanned} scanned</span>}
    </div>
  );
}

/** Compact status list for one BC job: one line per purchase line. */
export function BcPurchaseStatuses({ jobNo, compact = false }: { jobNo: string; compact?: boolean }) {
  const { data, error, reload } = useApi<PurchaseStatus[]>(`/integration/bc/purchaseStatuses?jobNo=${encodeURIComponent(jobNo)}`);
  // The CPO orders on BC's page in another tab; poll so the status here follows.
  useEffect(() => {
    const t = setInterval(reload, 10000);
    return () => clearInterval(t);
  }, [reload]);
  if (error) return <div className="muted small">BC purchases: {error}</div>;
  if (!data) return null;
  if (!data.length) return compact ? null : <div className="muted small">No purchases in BC for {jobNo} yet.</div>;
  if (compact) {
    const counts = data.reduce<Record<string, number>>((m, l) => ({ ...m, [l.status]: (m[l.status] ?? 0) + 1 }), {});
    return (
      <div className="small bc-purchases">
        BC purchases: {Object.entries(counts).map(([s, n]) => <span key={s} className={`bc-ps s-${s.replace(/\s/g, '')}`}>{n} {s}</span>)}
      </div>
    );
  }
  return (
    <table className="table small">
      <thead><tr><th>Item</th><th className="num">Qty</th><th>Status</th><th>BC PO</th><th>Requested</th><th>Promised</th><th>Delivered</th></tr></thead>
      <tbody>
        {data.map((l, i) => (
          <tr key={`${l.requestNo}-${i}`}>
            <td>{l.itemNo} · {l.itemDescription}{l.acute ? ' (acute)' : ''}</td>
            <td className="num">{l.qty}</td>
            <td><span className={`bc-ps s-${l.status.replace(/\s/g, '')}`}>{l.status}</span>{l.reason && <div className="muted">{l.reason}</div>}</td>
            <td className="mono">{l.poNo ?? '—'}</td>
            <td>{l.requestedDeliveryDate ?? '—'}</td>
            <td>{l.promisedDeliveryDate ?? '—'}</td>
            <td>{l.deliveryDate ?? '—'}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
