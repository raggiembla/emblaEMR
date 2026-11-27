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

// Nymbl's search panel (current Nymbl, 27.11 screenshot). It filters as you type; Nymbl needs a Search click.
// Invoice and credit memo numbers live in Business Central (vendor invoices are matched there), so those two fields point to BC.
const NO_FILTER = {
  orderNo: '', partNo: '', patient: '', status: '', createdBy: '', vendor: '', manufacturer: '',
  from: '', to: '', serial: '', rma: '', inventory: 'show', practitioner: '',
};
type Filter = typeof NO_FILTER;

const has = (values: (string | null | undefined)[], q: string) => {
  const s = q.trim().toLowerCase();
  return !s || values.some((v) => v?.toLowerCase().includes(s));
};

function matches(p: PurchaseOrder, f: Filter): boolean {
  const find = p.find;
  const statusOk = !f.status || bcLabel(p).text.startsWith(f.status) || p.manualStatus === f.status;
  return statusOk
    && has([p.poNo, p.reference, ...(find?.bcPoNos ?? [])], f.orderNo)
    && has(find?.itemNos ?? [], f.partNo)
    && has(find?.patients ?? [], f.patient)
    && has(find?.serials ?? [], f.serial)
    && has(find?.rmas ?? [], f.rma)
    && (!f.createdBy || p.createdBy === f.createdBy)
    && (!f.vendor || p.vendors.includes(f.vendor))
    && (!f.manufacturer || !!find?.manufacturers.includes(f.manufacturer))
    && (!f.practitioner || !!find?.practitioners.includes(f.practitioner))
    && (!f.from || (p.dateOrdered ?? '') >= f.from)
    && (!f.to || (!!p.dateOrdered && p.dateOrdered <= f.to))
    && (f.inventory === 'show' || (f.inventory === 'hide' ? !find?.stockOnly : !!find?.stockOnly));
}

function exportCsv(rows: PurchaseOrder[]) {
  const header = ['PO #', 'Reference', 'Created on', 'Created by', 'Ordered on', 'Expected', 'Ship to', 'Vendor', 'Lines', 'Sub total', 'Total', 'Status', 'Business Central'];
  const cells = (p: PurchaseOrder) => [p.poNo, p.reference ?? '', p.createdAt.slice(0, 10), p.createdBy ?? '', p.dateOrdered ?? '', p.dateExpected ?? '',
    p.deliveryLocation ?? '', p.vendors.join('; '), p.lineCount, p.itemsSubtotal, p.grandTotal, MANUAL_LABEL[p.manualStatus], bcLabel(p).text];
  const csv = [header, ...rows.map(cells)].map((r) => r.map((v) => `"${String(v).replace(/"/g, '""')}"`).join(',')).join('\r\n');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
  a.download = `purchase-orders-${new Date().toISOString().slice(0, 10)}.csv`;
  a.click();
  URL.revokeObjectURL(a.href);
}

const uniq = (v: (string | null | undefined)[]) => [...new Set(v.filter((x): x is string => !!x))].sort();

export function PurchaseOrderList() {
  const navigate = useNavigate();
  const { can } = useSession();
  const list = useApi<PurchaseOrder[]>('/purchase-orders');
  const [f, setF] = useState<Filter>(NO_FILTER);
  const set = (k: keyof Filter) => (e: { target: { value: string } }) => setF((old) => ({ ...old, [k]: e.target.value }));
  const poll = useCallback(() => {
    if (list.data?.some((p) => p.bc.status === 'pending' || ['Ordered', 'Pending Approval', 'Partially Received'].includes(p.bc.state ?? ''))) list.reload();
  }, [list]);
  usePolling(poll, 4000);
  const all = list.data ?? [];
  const rows = useMemo(() => all.filter((p) => matches(p, f)), [all, f]);
  const opts = useMemo(() => ({
    createdBy: uniq(all.map((p) => p.createdBy)),
    vendors: uniq(all.flatMap((p) => p.vendors)),
    manufacturers: uniq(all.flatMap((p) => p.find?.manufacturers ?? [])),
    practitioners: uniq(all.flatMap((p) => p.find?.practitioners ?? [])),
  }), [all]);
  const filtered = JSON.stringify(f) !== JSON.stringify(NO_FILTER);

  return (
    <>
      <div className="toolbar">
        <h1 className="page-title">Purchasing <small>All Purchase Orders</small></h1>
        <span style={{ flex: 1 }} />
        {can('orders.write') && <button className="primary" onClick={() => navigate('/purchasing/new')}>+ New Purchase Order</button>}
      </div>
      <Crumbs here="All Purchase Orders" />
      <Card>
        <div className="appt-filters po-filters">
          <label>Order number<input value={f.orderNo} onChange={set('orderNo')} placeholder="EPO-… or BC PO no." /></label>
          <label>Part number<input value={f.partNo} onChange={set('partNo')} /></label>
          <label className="span-2">Patient<input value={f.patient} onChange={set('patient')} placeholder="Name or patient #" /></label>
          <label>Status
            <select value={f.status} onChange={set('status')}>
              <option value="">All</option>
              {['Ordered', 'Pending Approval', 'Partially Received', 'Received', 'Rejected', 'Sending'].map((s) => <option key={s}>{s}</option>)}
              <option value="on_hold">On hold</option>
              <option value="cancelled">Cancelled</option>
            </select>
          </label>
          <label>Created by
            <select value={f.createdBy} onChange={set('createdBy')}><option value="">All</option>{opts.createdBy.map((v) => <option key={v}>{v}</option>)}</select>
          </label>

          <label>Vendor
            <select value={f.vendor} onChange={set('vendor')}><option value="">All</option>{opts.vendors.map((v) => <option key={v}>{v}</option>)}</select>
          </label>
          <label>Manufacturer
            <select value={f.manufacturer} onChange={set('manufacturer')}><option value="">All</option>{opts.manufacturers.map((v) => <option key={v}>{v}</option>)}</select>
          </label>
          <label>Ordered on or after<input type="date" value={f.from} onChange={set('from')} /></label>
          <label>Ordered on or before<input type="date" value={f.to} onChange={set('to')} /></label>
          <label title="Vendor invoices are matched in Business Central">Invoice number<input disabled placeholder="In Business Central" /></label>
          <label title="Credit memos are posted in Business Central">Credit memo<input disabled placeholder="In Business Central" /></label>

          <label>Serial number<input value={f.serial} onChange={set('serial')} /></label>
          <label>RMA number<input value={f.rma} onChange={set('rma')} /></label>
          <label title="Inventory POs: stock orders with no patient on any line">Inventory POs
            <select value={f.inventory} onChange={set('inventory')}>
              <option value="show">Show</option><option value="hide">Hide</option><option value="only">Only inventory POs</option>
            </select>
          </label>
          <label>Treating practitioner
            <select value={f.practitioner} onChange={set('practitioner')}><option value="">All</option>{opts.practitioners.map((v) => <option key={v}>{v}</option>)}</select>
          </label>
          <label>Matches<input readOnly value={rows.length} className="po-matches" /></label>
          <div className="po-filter-actions">
            <button type="button" disabled={!filtered} onClick={() => setF(NO_FILTER)}>Clear</button>
            <button type="button" className="btn-green" disabled={!rows.length} onClick={() => exportCsv(rows)}>Export</button>
          </div>
        </div>
      </Card>
      <Card>
        <div className="rx-toolbar">
          <span className="muted small">{rows.length} of {all.length} purchase orders · {money(rows.reduce((s, p) => s + p.grandTotal, 0))}</span>
        </div>
        <Status {...list} />
        {list.data && (
          <div className="table-scroll">
            <table className="grid clickable po-table">
              <thead>
                <tr><th>PO #</th><th>Created on</th><th>Created by</th><th>Ordered on</th><th>Expected</th><th>Ship to</th><th>Vendor</th>
                  <th className="num">Lines</th><th className="num">Sub total</th><th className="num">Total</th><th>Status</th><th>Business Central</th></tr>
              </thead>
              <tbody>
                {rows.map((p) => {
                  const bc = bcLabel(p);
                  return (
                    <tr key={p.id} onClick={() => navigate(`/purchasing/orders/${p.id}`)}>
                      <td className="mono">
                        <Link to={`/purchasing/orders/${p.id}`} onClick={(e) => e.stopPropagation()}>{p.poNo}</Link>
                        {p.reference && <div className="muted small">{p.reference}</div>}
                      </td>
                      <td>{p.createdAt.slice(0, 10)}</td>
                      <td className="small">{p.createdBy ?? '—'}</td>
                      <td>{p.dateOrdered ?? '—'}</td>
                      <td>{p.dateExpected ?? '—'}</td>
                      <td className="small">{p.deliveryLocation ?? '—'}</td>
                      <td>{p.vendors.join(', ') || '—'}</td>
                      <td className="num">{p.lineCount}</td>
                      <td className="num">{money(p.itemsSubtotal)}</td>
                      <td className="num"><b>{money(p.grandTotal)}</b></td>
                      <td>{MANUAL_LABEL[p.manualStatus]}</td>
                      <td>
                        <span className={`po-badge ${bc.cls}`}>{bc.text}</span>
                        {p.bc.pendingApproval > 0 && <span className="muted small"> · {p.bc.pendingApproval} to approve</span>}
                      </td>
                    </tr>
                  );
                })}
                {!rows.length && (
                  <tr><td colSpan={12} className="po-none">
                    {all.length ? 'No purchase orders match the search.' : 'No purchase orders yet. Create one with New Purchase Order.'}
                  </td></tr>
                )}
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
