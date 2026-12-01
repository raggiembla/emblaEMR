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
    <a className="pc-btn orange" href={bcPage('purchase-request.html', { job: jobNo, resource: resourceNo(session.user.email) })}
      target="_blank" rel="noreferrer" title={`Business Central's Purchase Request page for job ${jobNo}`}>
      🛒 Order in BC ↗
    </a>
  );
}

/** Compact status list for one BC job: one line per purchase line. */
export function BcPurchaseStatuses({ jobNo, compact = false }: { jobNo: string; compact?: boolean }) {
  const { data, error } = useApi<PurchaseStatus[]>(`/integration/bc/purchaseStatuses?jobNo=${encodeURIComponent(jobNo)}`);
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
