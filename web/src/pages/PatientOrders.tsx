import { Fragment, useMemo, useState, type FormEvent } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import { postJson, useApi } from '../api';
import { Card, OrderTable, Status } from '../components';
import { TYPE_LABEL, money } from '../format';
import { useSession } from '../session';
import type { CatalogItem, Condition, Order, OrderSummary, OrderType, Tag } from '../types';

const SIDES = ['', 'Left', 'Right', 'Bilateral'];

export default function PatientOrders({ id, tags }: { id: string; tags: Tag[] }) {
  const { can } = useSession();
  const orders = useApi<OrderSummary[]>(`/patients/${id}/orders`);
  // The form is open while the URL has ?new=1, so "New Prescription" on the patient screen opens it at once.
  const [params, setParams] = useSearchParams();
  const creating = params.has('new');
  const setCreating = (open: boolean) => setParams(open ? { new: '1' } : {}, { replace: true });

  return (
    <>
      <div className="toolbar">
        {/* "Prescription", not "order": in purchasing, an order is a vendor order (Nymbl calls these prescriptions too). */}
        {!creating && can('orders.write') && <button className="primary" onClick={() => setCreating(true)}>New prescription</button>}
        {orders.data && <span className="muted">{orders.data.length} prescriptions</span>}
      </div>
      {creating && <NewOrder patientId={id} tags={tags} onCancel={() => setCreating(false)} />}
      <Status {...orders} />
      {orders.data && (orders.data.length
        ? <OrderTable orders={orders.data} showPatient={false} />
        : !creating && <p className="muted">No prescriptions for this patient.</p>)}
    </>
  );
}

function NewOrder({ patientId, tags, onCancel }: { patientId: string; tags: Tag[]; onCancel: () => void }) {
  const navigate = useNavigate();
  // Billing codes (HCPCS) and finished goods, both from BC (GetItems); codes first.
  const catalog = useApi<CatalogItem[]>('/catalog?prescribe=1');
  const [find, setFind] = useState('');
  const conditions = useApi<Condition[]>(`/patients/${patientId}/conditions`);

  const [type, setType] = useState<OrderType>(tags.includes('amputation') ? 'prosthesis' : 'orthosis');
  const [side, setSide] = useState('');
  const [diagnosisCode, setDiagnosisCode] = useState('');
  const [practitioner, setPractitioner] = useState('');
  const [notes, setNotes] = useState('');
  const [qty, setQty] = useState<Record<string, number>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // O&P-relevant diagnoses first, then the rest; one entry per SNOMED code.
  const diagnoses = useMemo(() => {
    const seen = new Set<string>();
    const unique = (conditions.data ?? []).filter((c) => !seen.has(c.code) && seen.add(c.code));
    return [...unique.filter((c) => c.tag), ...unique.filter((c) => !c.tag && !c.description.includes('(finding)'))];
  }, [conditions.data]);
  const diagnosis = diagnoses.find((c) => c.code === diagnosisCode);

  const items = catalog.data?.filter((i) => i.type === type) ?? [];
  const lines = items.filter((i) => qty[i.itemNo] > 0);
  // Search: every word must appear in the code, name, item no. or category. Chosen lines always stay visible.
  const words = find.toLowerCase().split(/\s+/).filter(Boolean);
  const shown = items.filter((i) => qty[i.itemNo] > 0
    || words.every((w) => [i.itemNo, i.name, i.hcpcs, i.category].some((v) => String(v ?? '').toLowerCase().includes(w))));
  const codes = shown.filter((i) => i.kind === 'hcpcs');
  const goods = shown.filter((i) => i.kind !== 'hcpcs');
  const total = lines.reduce((s, i) => s + i.unitPrice * qty[i.itemNo], 0);

  const changeType = (t: OrderType) => {
    setType(t);
    setQty({});
  };

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const order = await postJson<Order>(`/patients/${patientId}/orders`, {
        type,
        side: side || undefined,
        diagnosisCode: diagnosis?.code,
        diagnosis: diagnosis?.description,
        practitioner: practitioner.trim() || undefined,
        notes: notes.trim() || undefined,
        items: lines.map((i) => ({ itemNo: i.itemNo, qty: qty[i.itemNo] })),
      });
      navigate(`/orders/${order.id}`);
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  }

  return (
    <Card title="New prescription">
      <form className="order-form" onSubmit={submit}>
        <div className="fields">
          <label>Type
            <select value={type} onChange={(e) => changeType(e.target.value as OrderType)}>
              {(Object.keys(TYPE_LABEL) as OrderType[]).map((t) => <option key={t} value={t}>{TYPE_LABEL[t]}</option>)}
            </select>
          </label>
          <label>Side
            <select value={side} onChange={(e) => setSide(e.target.value)}>
              {SIDES.map((s) => <option key={s} value={s}>{s || '—'}</option>)}
            </select>
          </label>
          <label className="wide">Diagnosis
            <select value={diagnosisCode} onChange={(e) => setDiagnosisCode(e.target.value)}>
              <option value="">—</option>
              {diagnoses.map((c) => <option key={c.code} value={c.code}>{c.description}{c.tag ? ' ★' : ''}</option>)}
            </select>
          </label>
          <label>Practitioner
            <input value={practitioner} onChange={(e) => setPractitioner(e.target.value)} placeholder="e.g. J. Doe, CPO" />
          </label>
          <label className="wide">Notes
            <input value={notes} onChange={(e) => setNotes(e.target.value)} />
          </label>
        </div>

        <Status {...catalog} />
        {catalog.data && !catalog.data.length && (
          <p className="error">The item list is empty. It comes from Business Central: check the Integration page.</p>
        )}
        <div className="rx-find">
          <input type="search" value={find} onChange={(e) => setFind(e.target.value)} placeholder="Find a code or item: L5981, foot, liner…" />
          <span className="muted small">{codes.length} billing code{codes.length === 1 ? '' : 's'} · {goods.length} item{goods.length === 1 ? '' : 's'} from stock</span>
        </div>
        <table className="grid compact">
          <thead><tr><th>Item</th><th>HCPCS</th><th>Category</th><th className="num">Price</th><th className="num">In stock</th><th className="num">Qty</th></tr></thead>
          <tbody>
            {[
              ['Billing codes (HCPCS)', 'Billed to the payer. The device itself is ordered in Purchasing (🛒 Order devices) and put on the job there.', codes],
              ['Finished goods from stock', 'Taken from the clinic\'s stock at delivery.', goods],
            ].map(([title, hint, rows]) => (rows as CatalogItem[]).length > 0 && (
              <Fragment key={title as string}>
                <tr className="rx-group"><td colSpan={6}><b>{title as string}</b> <span className="muted small">{hint as string}</span></td></tr>
                {(rows as CatalogItem[]).map((i) => (
                  <tr key={i.itemNo} className={qty[i.itemNo] ? 'selected' : ''}>
                    <td>{i.name}<div className="muted small">{i.kind === 'hcpcs' ? 'Billing code' : i.itemNo}</div></td>
                    <td className="mono">{i.hcpcs}</td>
                    <td>{i.category}</td>
                    <td className="num">{money(i.unitPrice)}</td>
                    <td className={`num${i.inventory != null && (qty[i.itemNo] ?? 0) > i.inventory ? ' error' : ''}`}>{i.kind === 'hcpcs' ? '' : i.inventory ?? '—'}</td>
                    <td className="num">
                      <input
                        type="number" min={0} max={9} className="qty"
                        value={qty[i.itemNo] ?? 0}
                        onChange={(e) => setQty({ ...qty, [i.itemNo]: Math.max(0, Math.trunc(+e.target.value)) })}
                      />
                    </td>
                  </tr>
                ))}
              </Fragment>
            ))}
            {!codes.length && !goods.length && <tr><td colSpan={6} className="muted">Nothing matches "{find}".</td></tr>}
          </tbody>
        </table>

        <div className="actions">
          <span><b>{lines.length}</b> item(s) · <b>{money(total)}</b></span>
          <button type="button" onClick={onCancel} disabled={busy}>Cancel</button>
          <button className="primary" disabled={busy || !lines.length} data-guide="2b">Create prescription</button>
        </div>
        {error && <p className="error">{error}</p>}
      </form>
    </Card>
  );
}
