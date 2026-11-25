import { useCallback, useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { postJson, useApi, usePolling } from '../../api';
import { Card, Status } from '../../components';
import { money } from '../../format';
import { useSession } from '../../session';
import { LinkedInvoices } from './NewPurchaseOrder';
import type { PurchaseOrder } from './types';
import { MANUAL_LABEL, bcLabel } from './types';

// Nymbl mock-up: Purchasing → All Purchase Orders, one purchase order, and Vendors (UC-05). The status of each line
// comes back from Business Central's Order Status API: Ordered (a BC purchase order exists), Pending Approval (BC
// holds it for Procurement), Rejected, or Received.

const LINE_CLS: Record<string, string> = {
  Ordered: 'po-ordered', 'Pending Approval': 'po-approval', Rejected: 'po-failed', Received: 'po-received',
};

function Crumbs({ here }: { here: string }) {
  return (
    <div className="crumbs">
      <span className="crumb-home">⌂ Clinic</span>
      <span className="muted">›</span><span className="muted">Purchasing</span>
      <span className="muted">›</span><span>{here}</span>
    </div>
  );
}

export function PurchaseOrderList() {
  const navigate = useNavigate();
  const { can } = useSession();
  const list = useApi<PurchaseOrder[]>('/purchase-orders');
  const [filter, setFilter] = useState('');
  const poll = useCallback(() => {
    if (list.data?.some((p) => p.bc.status === 'pending' || ['Ordered', 'Pending Approval', 'Partially Received'].includes(p.bc.state ?? ''))) list.reload();
  }, [list]);
  usePolling(poll, 4000);
  const rows = useMemo(() => (list.data ?? []).filter((p) => !filter || bcLabel(p).text.startsWith(filter) || p.manualStatus === filter), [list.data, filter]);

  return (
    <>
      <div className="toolbar">
        <h1 className="page-title">Purchasing <small>All Purchase Orders</small></h1>
        <span style={{ flex: 1 }} />
        {can('orders.write') && <button className="primary" onClick={() => navigate('/purchasing/new')}>+ New Purchase Order</button>}
      </div>
      <Crumbs here="All Purchase Orders" />
      <Card>
        <div className="rx-toolbar">
          <label className="inline">Status in BC
            <select value={filter} onChange={(e) => setFilter(e.target.value)}>
              <option value="">All</option>
              {['Ordered', 'Pending Approval', 'Partially Received', 'Received', 'Rejected', 'Sending'].map((s) => <option key={s}>{s}</option>)}
              <option value="on_hold">On hold</option>
              <option value="cancelled">Cancelled</option>
            </select>
          </label>
          <span className="muted small">{rows.length} purchase orders · {money(rows.reduce((s, p) => s + p.grandTotal, 0))}</span>
        </div>
        <Status {...list} />
        {list.data && (
          <div className="table-scroll">
            <table className="grid clickable po-table">
              <thead>
                <tr><th>PO #</th><th>Reference</th><th>Date ordered</th><th>Date expected</th><th>Vendor</th><th className="num">Lines</th>
                  <th className="num">Grand total</th><th>Status</th><th>Business Central</th><th>Created by</th></tr>
              </thead>
              <tbody>
                {rows.map((p) => {
                  const bc = bcLabel(p);
                  return (
                    <tr key={p.id} onClick={() => navigate(`/purchasing/orders/${p.id}`)}>
                      <td className="mono"><Link to={`/purchasing/orders/${p.id}`} onClick={(e) => e.stopPropagation()}>{p.poNo}</Link></td>
                      <td>{p.reference ?? '—'}</td>
                      <td>{p.dateOrdered ?? '—'}</td>
                      <td>{p.dateExpected ?? '—'}</td>
                      <td>{p.vendors.join(', ') || '—'}</td>
                      <td className="num">{p.lineCount}</td>
                      <td className="num">{money(p.grandTotal)}</td>
                      <td>{MANUAL_LABEL[p.manualStatus]}</td>
                      <td>
                        <span className={`po-badge ${bc.cls}`}>{bc.text}</span>
                        {p.bc.pendingApproval > 0 && <span className="muted small"> · {p.bc.pendingApproval} to approve</span>}
                      </td>
                      <td className="small">{p.createdBy ?? '—'}</td>
                    </tr>
                  );
                })}
                {!rows.length && <tr><td colSpan={10} className="muted">No purchase orders yet. Create one with New Purchase Order.</td></tr>}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </>
  );
}

export function PurchaseOrderView() {
  const { id } = useParams();
  const { can } = useSession();
  const po = useApi<PurchaseOrder>(`/purchase-orders/${id}`);
  const [error, setError] = useState<string | null>(null);
  const p = po.data;
  // Follow BC while it is still working on this order: sending, approval, receipt.
  const poll = useCallback(() => {
    if (p && (p.bc.status === 'pending' || ['Ordered', 'Pending Approval', 'Partially Received'].includes(p.bc.state ?? ''))) po.reload();
  }, [p, po]);
  usePolling(poll, 3000);
  if (!p) return <Status {...po} />;
  const bc = bcLabel(p);

  async function send() {
    setError(null);
    try { po.setData(await postJson<PurchaseOrder>(`/purchase-orders/${p!.id}/send`, {})); } catch (e) { setError((e as Error).message); }
  }

  return (
    <>
      <div className="toolbar">
        <h1 className="page-title">Purchasing <small>Purchase Order {p.poNo}</small></h1>
        <span style={{ flex: 1 }} />
        <Link to="/purchasing/orders" className="back">⌃ All purchase orders</Link>
      </div>
      <Crumbs here={p.poNo} />
      <div className="po-panel">
        <div className="po-panel-head"><b>Purchase Order {p.poNo}</b> (Created at: {p.createdAt.slice(0, 19).replace('T', ' ')} by {p.createdBy ?? '—'})</div>
        <div className="po-bc-banner">
          <span>Business Central:</span> <span className={`po-badge ${bc.cls}`}>{bc.text}</span>
          {p.bc.status === 'sent' && (
            <span className="muted small">
              {p.bc.ordered} ordered · {p.bc.pendingApproval} waiting for approval · {p.bc.rejected} rejected · {p.bc.received} received
              {p.bc.syncedAt && ` · checked ${new Date(p.bc.syncedAt).toLocaleTimeString()}`}
            </span>
          )}
          {(p.bc.status === 'failed' || p.bc.status === 'not_sent') && p.manualStatus !== 'cancelled' && can('orders.write') && (
            <button onClick={send}>Send to Business Central</button>
          )}
        </div>
        {error && <p className="error">{error}</p>}
        <div className="facts po-facts">
          <span><b>Reference</b> {p.reference ?? '—'}</span>
          <span><b>Ordered</b> {p.dateOrdered ?? '—'}</span>
          <span><b>Expected</b> {p.dateExpected ?? '—'}</span>
          <span><b>Status</b> {MANUAL_LABEL[p.manualStatus]}</span>
          <span><b>Delivery location</b> {p.deliveryLocation ?? '—'}</span>
          {p.attn && <span><b>Attn</b> {p.attn}</span>}
        </div>
        <LinkedInvoices />
        <div className="table-scroll">
          <table className="grid po-lines">
            <thead>
              <tr><th>#</th><th>Item</th><th>Patient / Rx</th><th>Practitioner</th><th>Vendor</th><th>Type</th><th className="num">Qty</th>
                <th className="num">Pur. price</th><th className="num">Total</th><th>In Business Central</th></tr>
            </thead>
            <tbody>
              {p.lines?.map((l) => (
                <tr key={l.id}>
                  <td>{l.lineNo}</td>
                  <td>{l.description}<div className="muted small mono">{l.itemNo} · {l.unit}{l.serialNo ? ` · S/N ${l.serialNo}` : ''}</div></td>
                  <td className="small">
                    {l.patientId ? <Link to={`/patients/${l.patientId}`}>{l.patient}</Link> : <span className="muted">Stock</span>}
                    {l.orderId && <div><Link to={`/orders/${l.orderId}`}>{l.rxNo}</Link></div>}
                  </td>
                  <td className="small">{l.practitioner ?? '—'}</td>
                  <td className="small">{l.vendor ?? '—'}</td>
                  <td>{l.type}</td>
                  <td className="num">{l.quantity}</td>
                  <td className="num">{money(l.purPrice - l.discount)}</td>
                  <td className="num">{money(l.total)}</td>
                  <td>
                    {l.bc.status ? <span className={`po-badge ${LINE_CLS[l.bc.status] ?? ''}`}>{l.bc.status}</span> : <span className="muted">—</span>}
                    {l.bc.poNo && <span className="mono small"> {l.bc.poNo}</span>}
                    {l.bc.reason && <div className="small po-reason">{l.bc.reason}</div>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="po-bottom">
          <div className="po-notes">{p.notes && <><b>Notes</b><p>{p.notes}</p></>}</div>
          <dl className="totals po-totals-view">
            <dt>Items sub-totals</dt><dd>{money(p.itemsSubtotal)}</dd>
            {p.totals.discount > 0 && <><dt>Discount</dt><dd>-{money(p.totals.discount)}</dd></>}
            {p.totals.addCharges > 0 && <><dt>Add. charges</dt><dd>{money(p.totals.addCharges)}</dd></>}
            {p.totals.restocking > 0 && <><dt>Restocking</dt><dd>{money(p.totals.restocking)}</dd></>}
            {p.totals.salesTax > 0 && <><dt>Sales tax</dt><dd>{money(p.totals.salesTax)}</dd></>}
            {p.totals.shipping > 0 && <><dt>Shipping</dt><dd>{money(p.totals.shipping)}</dd></>}
            <dt><b>Grand total</b></dt><dd><b>{money(p.grandTotal)}</b></dd>
          </dl>
        </div>
      </div>
      <p className="muted small">Lines waiting for approval are approved or rejected by Procurement in Business Central (its Purchasing tab).
        This page follows BC by itself.</p>
    </>
  );
}

interface Vendor { name: string; phone: string | null; manufacturer: string | null; items: number; categories: string }

export function Vendors() {
  const vendors = useApi<Vendor[]>('/vendors');
  return (
    <>
      <h1 className="page-title">Purchasing <small>Vendors</small></h1>
      <Crumbs here="Vendors" />
      <Card>
        <p className="muted small">Vendors come with the item list from Business Central (vendor master data is kept in Profisee).</p>
        <Status {...vendors} />
        {vendors.data && (
          <table className="grid">
            <thead><tr><th>Vendor</th><th>Phone</th><th>Manufacturer</th><th className="num">Items</th><th>Categories</th></tr></thead>
            <tbody>
              {vendors.data.map((v) => (
                <tr key={v.name}><td><b>{v.name}</b></td><td>{v.phone ?? '—'}</td><td>{v.manufacturer ?? '—'}</td>
                  <td className="num">{v.items}</td><td className="small">{v.categories.split(',').join(', ')}</td></tr>
              ))}
              {!vendors.data.length && <tr><td colSpan={5} className="muted">No vendors yet: the item list hasn't synced from BC.</td></tr>}
            </tbody>
          </table>
        )}
      </Card>
    </>
  );
}
