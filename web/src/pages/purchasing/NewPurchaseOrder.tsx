import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import { getJson, postJson, useApi } from '../../api';
import { Status } from '../../components';
import { money } from '../../format';
import type { OrderSummary, PatientSummary } from '../../types';
import type { CatalogItem, PurchaseOrder, PurchasingOptions } from './types';
import { MANUAL_LABEL } from './types';

// Nymbl mock-up: Purchasing → New Purchase Order (UC-05). Laid out like Nymbl's form. Save sends the lines straight to
// Business Central's Order Item Request API, through the thin API layer: no purchasing web app in between.

interface LineForm {
  key: number;
  patient: PatientSummary | null;
  patientQuery: string;
  patientHits: PatientSummary[];
  orders: OrderSummary[];
  orderId: string;
  practitioner: string;
  itemQuery: string;
  itemNo: string;
  unit: string;
  discount: string;
  purPrice: string;
  quantity: string;
  patientSalePrice: string;
  serialNo: string;
  type: string;
  oneTime: boolean;
  split: boolean;
  rma: string;
  additional: string;
  salesTax: string;
  shipping: string;
  comments: string;
  warranty: string;
}

let nextKey = 1;
const emptyLine = (practitioner: string): LineForm => ({
  key: nextKey++, patient: null, patientQuery: '', patientHits: [], orders: [], orderId: '', practitioner, itemQuery: '', itemNo: '',
  unit: 'EA', discount: '0', purPrice: '', quantity: '1', patientSalePrice: '', serialNo: '', type: '', oneTime: false, split: false,
  rma: '', additional: '0', salesTax: '0', shipping: '0', comments: '', warranty: '',
});
const num = (s: string) => (Number.isFinite(Number(s)) ? Number(s) : 0);
const today = () => { const d = new Date(); return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10); };

export default function NewPurchaseOrder() {
  const navigate = useNavigate();
  const options = useApi<PurchasingOptions>('/purchasing/options');
  const catalog = useApi<CatalogItem[]>('/catalog');
  const createdAt = useMemo(() => new Date().toLocaleString('sv-SE').slice(0, 19), []);
  const [head, setHead] = useState({ reference: '', dateOrdered: today(), dateExpected: '', manualStatus: 'open', manualOn: false });
  const [single, setSingle] = useState({ patient: false, branch: true, vendor: false, practitioner: false });
  const [lines, setLines] = useState<LineForm[]>([]);
  const [ship, setShip] = useState({ attn: '', street: '', city: '', state: '', zip: '', country: 'US' });
  const [notes, setNotes] = useState('');
  const [po, setPo] = useState({ discount: '0', addCharges: '0', restocking: '0', salesTax: '0', shipping: '0' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const o = options.data;
  const items = useMemo(() => catalog.data ?? [], [catalog.data]);
  const byNo = useMemo(() => new Map(items.map((i) => [i.itemNo, i])), [items]);
  // The first line appears once the options (default practitioner) are in. From the patient screen (Quick Order,
  // /purchasing/new?patient=<id>) the line starts with that patient and their open prescription.
  const [params] = useSearchParams();
  const prefill = params.get('patient');
  useEffect(() => {
    if (!o || lines.length) return;
    const first = emptyLine(o.defaultPractitioner ?? '');
    setLines([first]);
    if (prefill) {
      getJson<PatientSummary>(`/patients/${encodeURIComponent(prefill)}`)
        .then((p) => pickPatient(first, p))
        .catch(() => setError('The patient from the link was not found'));
    }
  }, [o, lines.length]);

  const firstVendor = byNo.get(lines[0]?.itemNo ?? '')?.vendor ?? null;
  const itemChoices = single.vendor && firstVendor ? items.filter((i) => i.vendor === firstVendor) : items;

  const update = (key: number, change: Partial<LineForm>) =>
    setLines((ls) => ls.map((l) => (l.key === key ? { ...l, ...change } : l)));

  function pickItem(l: LineForm, text: string) {
    const itemNo = text.split(' · ')[0].trim();
    const it = byNo.get(itemNo);
    update(l.key, it
      ? { itemQuery: `${it.itemNo} · ${it.name}`, itemNo: it.itemNo, purPrice: String(it.unitCost ?? it.unitPrice), patientSalePrice: String(it.unitPrice) }
      : { itemQuery: text, itemNo: '' });
  }
  async function findPatient(l: LineForm, text: string) {
    update(l.key, { patientQuery: text });
    const hits = text.trim().length >= 2 ? (await getJson<PatientSummary[]>(`/patients?q=${encodeURIComponent(text)}`)).slice(0, 6) : [];
    update(l.key, { patientHits: hits });
  }
  async function pickPatient(l: LineForm, p: PatientSummary) {
    const orders = await getJson<OrderSummary[]>(`/patients/${p.id}/orders`);
    update(l.key, { patient: p, patientHits: [], patientQuery: '', orders, orderId: orders.find((x) => x.status !== 'delivered' && x.status !== 'cancelled')?.id ?? '', type: 'Patient' });
  }

  // "Single …" boxes: the first line's value goes on every line.
  const effective = (l: LineForm, i: number): LineForm => (i === 0 ? l : {
    ...l,
    ...(single.patient && { patient: lines[0].patient, orderId: lines[0].orderId }),
    ...(single.practitioner && { practitioner: lines[0].practitioner }),
  });
  const lineTotal = (l: LineForm) => Math.round(((num(l.purPrice) - num(l.discount)) * num(l.quantity) + num(l.additional) + num(l.salesTax) + num(l.shipping)) * 100) / 100;
  const subtotal = lines.reduce((s, l) => s + lineTotal(l), 0);
  const sum = (k: 'discount' | 'additional' | 'salesTax' | 'shipping') => lines.reduce((s, l) => s + (k === 'discount' ? num(l.discount) * num(l.quantity) : num(l[k])), 0);
  const grand = subtotal - num(po.discount) + num(po.addCharges) + num(po.restocking) + num(po.salesTax) + num(po.shipping);
  const missing = lines.some((l) => !l.itemNo || !(num(l.quantity) >= 1));

  async function save(e: FormEvent) {
    e.preventDefault();
    if (!o) return;
    setBusy(true);
    setError(null);
    try {
      const created = await postJson<PurchaseOrder>('/purchase-orders', {
        reference: head.reference, dateOrdered: head.dateOrdered, dateExpected: head.dateExpected || undefined,
        manualStatus: head.manualOn ? head.manualStatus : 'open',
        attn: ship.attn, street: ship.street, city: ship.city, state: ship.state, zip: ship.zip, country: ship.country, notes,
        discount: num(po.discount), addCharges: num(po.addCharges), restocking: num(po.restocking), salesTax: num(po.salesTax), shipping: num(po.shipping),
        lines: lines.map((raw, i) => {
          const l = effective(raw, i);
          return {
            patientId: l.patient?.id, orderId: l.orderId || undefined, branch: o.branch.id, practitioner: l.practitioner || undefined,
            itemNo: l.itemNo, unit: l.unit, discount: num(l.discount), purPrice: l.purPrice === '' ? undefined : num(l.purPrice),
            quantity: Math.trunc(num(l.quantity)), patientSalePrice: l.patientSalePrice === '' ? undefined : num(l.patientSalePrice),
            serialNo: l.serialNo || undefined, type: l.type || undefined, oneTime: l.oneTime, split: l.split, rma: l.rma || undefined,
            additional: num(l.additional), salesTax: num(l.salesTax), shipping: num(l.shipping),
            comments: l.comments || undefined, warranty: l.warranty || undefined,
          };
        }),
      });
      navigate(`/purchasing/orders/${created.id}`);
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  }

  return (
    <form onSubmit={save}>
      <div className="toolbar">
        <h1 className="page-title">Purchasing <small>New Purchase Order</small></h1>
        <span style={{ flex: 1 }} />
        <button type="button" onClick={() => navigate('/purchasing/orders')}>⌃ Back</button>
      </div>
      <div className="crumbs">
        <span className="crumb-home">⌂ {o?.branch.name ?? 'Clinic'}</span>
        <span className="muted">›</span><span className="muted">Purchasing</span>
        <span className="muted">›</span><span>New Purchase Order</span>
      </div>
      <Status {...options} />
      <Status {...catalog} />
      {o && (
        <>
          <div className="actions"><button className="btn-save" disabled={busy || missing}>Save</button></div>
          <div className="po-panel">
            <div className="po-panel-head"><b>New Purchase Order</b> (Created at: {createdAt})</div>
            <div className="po-grid po-head">
              <label>Reference #<input value={head.reference} onChange={(e) => setHead({ ...head, reference: e.target.value })} maxLength={60} /></label>
              <label>Date ordered<input type="date" value={head.dateOrdered} onChange={(e) => setHead({ ...head, dateOrdered: e.target.value })} /></label>
              <label>Date expected<input type="date" value={head.dateExpected} onChange={(e) => setHead({ ...head, dateExpected: e.target.value })} /></label>
              <label>Manual status selection
                <span className="po-inline">
                  <input type="checkbox" checked={head.manualOn} onChange={(e) => setHead({ ...head, manualOn: e.target.checked })} aria-label="Set status manually" />
                  <select value={head.manualStatus} disabled={!head.manualOn} onChange={(e) => setHead({ ...head, manualStatus: e.target.value })}>
                    {o.manualStatuses.map((s) => <option key={s} value={s}>{MANUAL_LABEL[s]}</option>)}
                  </select>
                </span>
              </label>
            </div>
            <LinkedInvoices />
            <div className="po-singles">
              {(['patient', 'branch', 'vendor', 'practitioner'] as const).map((k) => (
                <label key={k}><input type="checkbox" checked={single[k]} disabled={k === 'branch'}
                  onChange={(e) => setSingle({ ...single, [k]: e.target.checked })} /> Single {k[0].toUpperCase() + k.slice(1)}</label>
              ))}
            </div>

            {lines.map((raw, i) => {
              const l = effective(raw, i);
              const it = byNo.get(l.itemNo);
              const shared = (k: 'patient' | 'practitioner') => i > 0 && single[k];
              return (
                <div key={l.key} className="po-line">
                  <div className="po-line-no">Line {i + 1}</div>
                  <div className="po-grid po-line-top">
                    <label className="span2">Patient
                      {shared('patient') ? <input readOnly value={l.patient ? `# ${l.patient.patientNo} | ${l.patient.lastName}, ${l.patient.firstName}` : '— (stock)'} />
                        : l.patient ? (
                          <span className="picked-patient"># {l.patient.patientNo} | {l.patient.lastName}, {l.patient.firstName}
                            <button type="button" className="link" onClick={() => update(l.key, { patient: null, orders: [], orderId: '', type: 'Stock' })}>clear</button></span>
                        ) : (
                          <span className="po-picker">
                            <input value={l.patientQuery} onChange={(e) => void findPatient(l, e.target.value)} placeholder="Name, # or DOB (optional: leave empty for stock)" />
                            {!!l.patientHits.length && (
                              <ul className="picker">{l.patientHits.map((p) => (
                                <li key={p.id}><button type="button" onClick={() => void pickPatient(l, p)}># {p.patientNo} | {p.lastName}, {p.firstName} · {p.birthDate}</button></li>
                              ))}</ul>
                            )}
                          </span>
                        )}
                    </label>
                    <label>Prescription
                      <select value={l.orderId} disabled={!l.patient || shared('patient')} onChange={(e) => update(l.key, { orderId: e.target.value })}>
                        <option value="">—</option>
                        {l.orders.map((x) => <option key={x.id} value={x.id}>{x.orderNo} · {x.status}</option>)}
                      </select>
                    </label>
                    <label>Branch<select disabled><option>{o.branch.name}</option></select></label>
                    <label>Practitioner
                      <select value={l.practitioner} disabled={shared('practitioner')} onChange={(e) => update(l.key, { practitioner: e.target.value })}>
                        <option value="">Select a practitioner</option>
                        {o.practitioners.map((p) => <option key={p}>{p}</option>)}
                      </select>
                    </label>
                  </div>

                  <div className="po-line-body">
                    <div className="po-grid po-line-fields">
                      <label className="span2">Item *
                        <input list="po-items" value={l.itemQuery} onChange={(e) => pickItem(l, e.target.value)} placeholder="Search for item"
                          className={!l.itemNo ? 'po-required' : undefined} />
                        {!l.itemNo && <span className="po-error">Item is required.</span>}
                      </label>
                      <label>Part number<input readOnly value={it?.itemNo ?? ''} /></label>
                      <label>Category<input readOnly value={it?.category ?? ''} /></label>
                      <label>Patient sale price<input inputMode="decimal" value={l.patientSalePrice} onChange={(e) => update(l.key, { patientSalePrice: e.target.value })} placeholder="0.00" /></label>
                      <label>Unit of measure
                        <select value={l.unit} onChange={(e) => update(l.key, { unit: e.target.value })}>{o.units.map((u) => <option key={u}>{u}</option>)}</select>
                      </label>
                      <label className="span2">Manufacturer<input readOnly value={it?.manufacturer ?? ''} /></label>
                      <label>Manufacturer phone<input readOnly value={it?.vendorPhone ?? ''} /></label>
                      <label className="span2">Vendor<input readOnly value={it?.vendor ?? ''} /></label>
                      <label>Vendor phone<input readOnly value={it?.vendorPhone ?? ''} /></label>
                      <label>Serial number<input value={l.serialNo} onChange={(e) => update(l.key, { serialNo: e.target.value })} maxLength={40} /></label>
                      <label>Type
                        <select value={l.type} onChange={(e) => update(l.key, { type: e.target.value })}>
                          <option value="">Select a type</option>{o.types.map((t) => <option key={t}>{t}</option>)}
                        </select>
                      </label>
                      <label className="po-check"><input type="checkbox" checked={l.oneTime} onChange={(e) => update(l.key, { oneTime: e.target.checked })} /> One time purchase</label>
                      <label className="po-check"><input type="checkbox" checked={l.split} onChange={(e) => update(l.key, { split: e.target.checked })} /> Split item</label>
                      <label>RMA #<input value={l.rma} onChange={(e) => update(l.key, { rma: e.target.value })} maxLength={40} /></label>
                      <label className="span3">Additional comments<textarea value={l.comments} onChange={(e) => update(l.key, { comments: e.target.value })} rows={2} /></label>
                      <label className="span3">Warranty information<textarea value={l.warranty} onChange={(e) => update(l.key, { warranty: e.target.value })} rows={2} /></label>
                    </div>
                    <div className="po-prices">
                      <PriceRow label="List price" value={it ? String(it.unitCost ?? it.unitPrice) : '0'} readOnly />
                      <PriceRow label="Discount" sign="-$" value={l.discount} onChange={(v) => update(l.key, { discount: v })} />
                      <PriceRow label="Pur. price" value={l.purPrice} onChange={(v) => update(l.key, { purPrice: v })} />
                      <PriceRow label="Quantity" sign="#" value={l.quantity} onChange={(v) => update(l.key, { quantity: v })} required />
                      {!(num(l.quantity) >= 1) && <span className="po-error">Quantity is required</span>}
                      <PriceRow label="Additional" value={l.additional} onChange={(v) => update(l.key, { additional: v })} />
                      <PriceRow label="Sales tax" value={l.salesTax} onChange={(v) => update(l.key, { salesTax: v })} />
                      <PriceRow label="Shipping" value={l.shipping} onChange={(v) => update(l.key, { shipping: v })} />
                      <PriceRow label="Total price" value={lineTotal(l).toFixed(2)} readOnly strong />
                      {it?.unitCost != null && num(l.purPrice) > it.unitCost * 1.2 && (
                        <span className="po-warn">More than 20% above the agreed cost ({money(it.unitCost)}): BC will hold this line for approval.</span>
                      )}
                    </div>
                  </div>
                  <div className="po-line-actions">
                    {lines.length > 1 && <button type="button" className="btn-delete" onClick={() => setLines((ls) => ls.filter((x) => x.key !== l.key))}>Delete line</button>}
                  </div>
                </div>
              );
            })}
            <datalist id="po-items">
              {itemChoices.map((x) => <option key={x.itemNo} value={`${x.itemNo} · ${x.name}`}>{x.vendor} · stock {x.inventory}</option>)}
            </datalist>
            <div className="po-add"><button type="button" className="primary" onClick={() => setLines((ls) => [...ls, emptyLine(o.defaultPractitioner ?? '')])}>Add Line Item</button></div>

            <div className="po-grid po-ship">
              <label className="span2">Delivery location<select disabled><option>{o.branch.name}</option></select></label>
              <label className="span4">Attn<input value={ship.attn} onChange={(e) => setShip({ ...ship, attn: e.target.value })} /></label>
              <label className="span6">Street address<input value={ship.street} onChange={(e) => setShip({ ...ship, street: e.target.value })} /></label>
              <label className="span2">City<input value={ship.city} onChange={(e) => setShip({ ...ship, city: e.target.value })} /></label>
              <label>State<input value={ship.state} onChange={(e) => setShip({ ...ship, state: e.target.value })} maxLength={30} /></label>
              <label>Zipcode<input value={ship.zip} onChange={(e) => setShip({ ...ship, zip: e.target.value })} maxLength={12} /></label>
              <label className="span2">Country<input readOnly value={ship.country} /></label>
            </div>

            <div className="po-bottom">
              <label className="po-notes">Notes<textarea value={notes} onChange={(e) => setNotes(e.target.value)} rows={6} /></label>
              <div className="po-totals">
                <h3>Purchase order totals</h3>
                <PriceRow label="Items sub-totals" value={subtotal.toFixed(2)} readOnly />
                <PriceRow label="Discount" sign="-$" value={po.discount} onChange={(v) => setPo({ ...po, discount: v })} />
                <PriceRow label="Add. charges" value={po.addCharges} onChange={(v) => setPo({ ...po, addCharges: v })} />
                <PriceRow label="Restocking" value={po.restocking} onChange={(v) => setPo({ ...po, restocking: v })} />
                <PriceRow label="Sales tax" value={po.salesTax} onChange={(v) => setPo({ ...po, salesTax: v })} />
                <PriceRow label="Shipping charges" value={po.shipping} onChange={(v) => setPo({ ...po, shipping: v })} />
                <PriceRow label="Grand total" value={grand.toFixed(2)} readOnly strong />
              </div>
              <div className="po-totals">
                <h3>View of item sub-totals</h3>
                <PriceRow label="Discount" sign="-$" value={sum('discount').toFixed(2)} readOnly />
                <PriceRow label="Additional" value={sum('additional').toFixed(2)} readOnly />
                <PriceRow label="Sales tax" value={sum('salesTax').toFixed(2)} readOnly />
                <PriceRow label="Shipping" value={sum('shipping').toFixed(2)} readOnly />
              </div>
            </div>
          </div>
          <div className="actions">
            <span className="muted small">Save sends the lines to Business Central. Lines BC can't accept as they are wait there for approval.</span>
            <button className="btn-save" disabled={busy || missing}>Save</button>
          </div>
          {error && <p className="error">{error}</p>}
        </>
      )}
    </form>
  );
}

function PriceRow({ label, value, onChange, sign = '$', readOnly = false, required = false, strong = false }: {
  label: string; value: string; onChange?: (v: string) => void; sign?: string; readOnly?: boolean; required?: boolean; strong?: boolean;
}) {
  return (
    <label className={`po-price${strong ? ' strong' : ''}`}>
      <span>{label}</span>
      <span className="po-money">
        <i>{sign}</i>
        <input inputMode="decimal" value={value} readOnly={readOnly} onChange={(e) => onChange?.(e.target.value)}
          className={required && !(Number(value) >= 1) ? 'po-required' : undefined} />
      </span>
    </label>
  );
}

/** Nymbl's "Linked Invoices": vendor invoices (AP) are matched in BC; shown empty in the mock-up. */
export function LinkedInvoices() {
  return (
    <div className="po-invoices">
      <div className="po-invoices-title">Linked invoices</div>
      <table className="grid compact">
        <thead><tr><th>Invoice #</th><th>Date</th><th>Credit memo</th></tr></thead>
        <tbody><tr><td colSpan={3} className="muted">No invoices found (vendor invoices are matched in Business Central)</td></tr></tbody>
      </table>
    </div>
  );
}
