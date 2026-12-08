import { useEffect } from 'react';
import { Link, useSearchParams } from 'react-router';
import { useApi } from './api';
import { bcPage, resourceNo } from './bc';
import { useSession } from './session';
import { useGuide } from './sidebar';
import { demoRun, useDoneSteps } from './guideDone';

// UC-07 Purchase request in BC (1.12.2026). What the EMR keeps of purchasing in the Business Central option: a button
// that opens BC's Purchase Request page for the job, and the statuses read back through GetPurchaseStatuses.
// No purchasing screens of its own.

export interface PurchaseStatus {
  jobNo: string; itemNo: string; itemDescription: string | null; qty: number; lineAmount: number; vendorNo: string | null;
  requestedDeliveryDate: string | null; orderDate: string | null; promisedDeliveryDate: string | null; deliveryDate: string | null;
  status: string; requestNo: string; poNo: string | null; reason: string | null; acute: boolean;
}

// The purchasing pages (BC's Clinic Purchasing), by the key the EMR uses in links: /patients/:id/purchasing?job=&page=
export const PURCHASING_PAGES = {
  order: ['purchase-request.html', 'New order'],
  consume: ['scan-to-job.html', 'Consume from stock'],
  history: ['purchasing.html#history', 'Order history'],
  job: ['purchasing.html#job', 'Job summary'],
  devices: ['purchasing.html#devices', 'Received devices'],
} as const;
export type PurchasingPage = keyof typeof PURCHASING_PAGES;

/** Where an EMR button goes: the patient's Purchasing tab, on the job and page given. Stays inside the EMR. */
export const purchasingLink = (patientId: string, jobNo: string, page: PurchasingPage, hcpcs?: string[]) =>
  `/patients/${patientId}/purchasing?job=${encodeURIComponent(jobNo)}&page=${page}${hcpcs?.length ? `&hcpcs=${encodeURIComponent(hcpcs.join(','))}` : ''}`;

/** The purchasing actions for one prescription (its BC job), where the CPO works: the order page and the patient screen.
 *  Replaces the three "↗" buttons that opened BC in a new window. Open job: order, consume, history; closed: history. */
export function PurchasingActions({ patientId, jobNo, open = true, size = 'normal', hcpcs, guide = true, status }:
  { patientId: string; jobNo: string; open?: boolean; size?: 'normal' | 'small'; hcpcs?: string[];
    /** Demo step 3 on this Order button. Only one per page, so a page with several gives false to the others. */
    guide?: boolean;
    /** The prescription's status: ordering before measurement asks first (in a clinic, devices are ordered after
     *  evaluation and measurement, once the physician has signed the order). */
    status?: string }) {
  const { can } = useSession();
  if (!can('orders.read')) return null;
  const write = open && can('orders.write');
  const small = size === 'small';
  const early = status === 'referral' || status === 'evaluation';
  const checkEarly = (e: { preventDefault(): void }) => {
    if (early && !confirm(`This prescription is still in ${status === 'referral' ? 'Referral' : 'Evaluation'}.\n\n`
      + 'In a clinic, devices are ordered after the evaluation and the measurement (and usually after the physician '
      + 'has signed the order with the L-codes, and the payer has approved it).\n\nOrder anyway?')) e.preventDefault();
  };
  return (
    <div className={`pa ${small ? 'pa-small' : ''}`}>
      {write && <Link className="pa-btn primary" to={purchasingLink(patientId, jobNo, 'order', hcpcs)} data-guide={guide ? '3' : undefined} onClick={checkEarly} title={`Order devices and components for BC job ${jobNo}`}>🛒 {small ? 'Order' : 'Order devices'}</Link>}
      {write && <Link className="pa-btn" to={purchasingLink(patientId, jobNo, 'consume')} title="Take items from the clinic's shelf: scan them to the job">▥ {small ? 'From stock' : 'Consume from stock'}</Link>}
      <Link className="pa-btn" to={purchasingLink(patientId, jobNo, 'history')} title="Order history, job summary and received devices">☰ {small ? 'Orders' : 'Orders & devices'}</Link>
    </div>
  );
}

// The patient screen's Purchasing tab (1.12.2026): BC's Clinic Purchasing pages shown inside the EMR, for one of the
// patient's BC jobs. The pages stay BC's (the selling point: no Purchase Module web app); the CPO just never leaves
// the patient. embed=1 hides BC's brand line so the frame fits under the EMR's own header. ?job= and ?page= in the
// EMR's URL pick the job and page, so buttons elsewhere in the EMR can land here.
export interface PurchasingJob { jobNo: string; label: string; delivered: boolean; hcpcs?: string[]; orderId?: string; orderNo?: string }

export function PurchasingFrame({ jobs }: { jobs: PurchasingJob[] }) {
  const { session } = useSession();
  const { guide } = useGuide();
  const [params, setParams] = useSearchParams();
  const done = useDoneSteps(); // the "Open prescription" link is step 12a only once step 11 is done
  const first = jobs.find((j) => !j.delivered) ?? jobs[0];
  if (!jobs.length) return <p className="muted">No prescription of this patient has a Business Central job yet, so there is nothing to purchase against.</p>;
  const wanted = params.get('job');
  const job = jobs.some((j) => j.jobNo === wanted) ? wanted! : first.jobNo;
  const current = jobs.find((j) => j.jobNo === job);
  const delivered = current?.delivered;
  const p = params.get('page');
  const page: PurchasingPage = p && p in PURCHASING_PAGES ? (p as PurchasingPage) : delivered ? 'history' : 'order';
  const set = (k: string, v: string) => { const n = new URLSearchParams(params); n.set(k, v); setParams(n, { replace: true }); };
  const [file, hash] = PURCHASING_PAGES[page][0].split('#');
  const line = params.get('line'); // a purchase line to open in Order history (from the clinic's list)
  // The prescription's billing codes: New order suggests devices for them ("By reimbursement code").
  const hcpcs = params.get('hcpcs') ?? jobs.find((j) => j.jobNo === job)?.hcpcs?.join(',') ?? '';
  const src = bcPage(file, { job, resource: resourceNo(session.user.name), embed: '1', guide: guide ? '1' : '0', run: demoRun(),
    ...(line ? { line } : {}), ...(hcpcs ? { hcpcs } : {}) }) + (hash ? `#${hash}` : '');
  return (
    <div className="pf">
      <div className="pf-bar">
        <label>Prescription / BC job{' '}
          <select value={job} onChange={(e) => set('job', e.target.value)}>
            {jobs.map((j) => <option key={j.jobNo} value={j.jobNo}>{j.label} · {j.jobNo}{j.delivered ? ' (delivered)' : ''}</option>)}
          </select>
        </label>
        <span className="muted small">Start in</span>
        <select value={page} onChange={(e) => set('page', e.target.value)}>
          {Object.entries(PURCHASING_PAGES).map(([k, [, l]]) => <option key={k} value={k}>{l}</option>)}
        </select>
        {current?.orderId && (
          // Back to the prescription itself (its status steps). Demo 12a points here: the patient's left column, with
          // the prescriptions, is hidden on this tab.
          <Link className="small" to={`/orders/${current.orderId}`} data-guide={!delivered && done.has('11c') ? '12a' : undefined} data-guide-nodone="">
            Open prescription {current.orderNo} →
          </Link>
        )}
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
