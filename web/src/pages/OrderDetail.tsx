import { Fragment, useCallback, useEffect, useState, type FormEvent } from 'react';
import { Link, useParams } from 'react-router';
import { postJson, useApi, usePolling } from '../api';
import { Card, MessagePill, Status, StatusPill } from '../components';
import { MESSAGE_LABEL, ORDER_FLOW, STATUS_LABEL, TYPE_LABEL, date, dateTime, money } from '../format';
import { BcPurchaseStatuses, PurchasingActions } from '../BcPurchases';
import { useSession } from '../session';
import type { BcJob, Order, OrderType } from '../types';

// Typical measurements a CPO takes for each kind of device. Free text is allowed too.
const MEASUREMENT_PRESETS: Record<OrderType, { name: string; unit: string }[]> = {
  prosthesis: [
    { name: 'Residual limb length', unit: 'cm' },
    { name: 'Residual limb circumference, proximal', unit: 'cm' },
    { name: 'Residual limb circumference, distal', unit: 'cm' },
    { name: 'Sound-side foot length', unit: 'cm' },
    { name: 'Body weight', unit: 'kg' },
  ],
  orthosis: [
    { name: 'Cobb angle', unit: '°' },
    { name: 'Chest circumference', unit: 'cm' },
    { name: 'Waist circumference', unit: 'cm' },
    { name: 'Hip circumference', unit: 'cm' },
    { name: 'Height', unit: 'cm' },
  ],
};

export default function OrderDetail() {
  const { id } = useParams();
  const { can } = useSession();
  const { data: o, error, loading, setData, reload } = useApi<Order>(`/orders/${id}`);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [note, setNote] = useState('');
  const [delivering, setDelivering] = useState(false);

  // Follow the integration while it is still working on this order (messages queued, or invoicing in BC to come).
  const inFlight = !!o && (o.erp.messages.some((m) => m.status === 'pending')
    || (o.erp.messages.length > 0 && o.status === 'delivered' && !o.events.some((e) => e.type === 'erp' && e.note?.includes('invoiced'))));
  const poll = useCallback(() => inFlight && reload(), [inFlight, reload]);
  usePolling(poll, 2000);

  if (!o) return <Status error={error} loading={loading} />;

  const closed = o.status === 'delivered' || o.status === 'cancelled';
  const editable = !closed && can('orders.write');
  const next = closed ? null : ORDER_FLOW[ORDER_FLOW.indexOf(o.status) + 1];

  async function act(path: string, body: unknown) {
    setBusy(true);
    setActionError(null);
    try {
      setData(await postJson<Order>(`/orders/${o!.id}${path}`, body));
      return true;
    } catch (e) {
      setActionError((e as Error).message);
      return false;
    } finally {
      setBusy(false);
    }
  }

  const move = async (status: string, extra: Record<string, unknown> = {}) => {
    if (status === 'cancelled' && !confirm(`Cancel ${o.orderNo}?`)) return;
    // UC-04: delivery opens a panel for serial numbers and shows what goes to Business Central.
    if (status === 'delivered' && !extra.serials) {
      setDelivering(true);
      return;
    }
    if (await act('/status', { status, note: note.trim() || undefined, ...extra })) {
      setNote('');
      setDelivering(false);
    }
  };

  return (
    <>
      <Link to="/orders" className="back">← Orders</Link>
      <header className="chart-header">
        <div>
          <h1>
            <span className="mono">{o.orderNo}</span> · {TYPE_LABEL[o.type]}
            <StatusPill status={o.status} />
          </h1>
          <div className="facts">
            <span><b>Patient</b> <Link to={`/patients/${o.patientId}/orders`}>{o.patientName}</Link></span>
            {o.side && <span><b>Side</b> {o.side}</span>}
            <span><b>Diagnosis</b> {o.diagnosis ?? '—'}{o.diagnosisCode && <span className="muted mono"> {o.diagnosisCode}</span>}</span>
            <span><b>Practitioner</b> {o.practitioner ?? '—'}</span>
            <span><b>Payer</b> {o.payer}</span>
            <span><b>Created</b> {date(o.createdAt)}</span>
          </div>
          {o.notes && <p className="notes">{o.notes}</p>}
        </div>
        {o.erp.jobNo && (
          <div className="pa-header">
            <span className="muted small">Purchasing · BC job <span className="mono">{o.erp.jobNo}</span></span>
            <PurchasingActions patientId={o.patientId} jobNo={o.erp.jobNo} open={!closed} status={o.status}
              hcpcs={[...new Set(o.items.map((i) => i.hcpcs).filter((h): h is string => !!h))]} />
          </div>
        )}
      </header>

      <ol className="stepper">
        {ORDER_FLOW.map((s, i) => {
          const at = ORDER_FLOW.indexOf(o.status);
          const state = o.status === 'cancelled' ? '' : i < at || o.status === 'delivered' ? 'done' : i === at ? 'current' : '';
          return <li key={s} className={state}>{STATUS_LABEL[s]}</li>;
        })}
      </ol>

      {editable && (
        <div className="actions">
          <input placeholder="Note (optional)" value={note} onChange={(e) => setNote(e.target.value)} />
          {next && (
            // Demo: Move to Evaluation = 2c and Move to Measurement = 2d (before ordering, as in a clinic). The later
            // moves are 12a, which counts as done only on the last one (Move to Delivered).
            <button className="primary" disabled={busy} onClick={() => move(next)}
              data-guide={next === 'evaluation' ? '2c' : next === 'measurement' ? '2d' : '12a'}
              data-guide-nodone={['evaluation', 'measurement', 'delivered'].includes(next) ? undefined : ''}>
              Move to {STATUS_LABEL[next]}
            </button>
          )}
          <button className="danger" disabled={busy} onClick={() => move('cancelled')}>Cancel order</button>
        </div>
      )}
      {delivering && editable && (
        <DeliveryPanel order={o} busy={busy} onCancel={() => setDelivering(false)}
          onDeliver={(serials) => move('delivered', { serials })} />
      )}
      {actionError && <p className="error">{actionError}</p>}

      <div className="columns order-columns">
        <Card title="Items">
          <table className="grid compact">
            <thead><tr><th>Item</th><th>HCPCS</th><th className="num">Qty</th><th className="num">Price</th><th className="num">Total</th></tr></thead>
            <tbody>
              {o.items.map((i) => (
                <tr key={i.id}>
                  <td>
                    {i.name}<div className="muted small">{i.itemNo} · {i.category}</div>
                    {i.serials.length > 0 && <div className="small mono">S/N {i.serials.join(', ')}</div>}
                  </td>
                  <td className="mono">{i.hcpcs}</td>
                  <td className="num">{i.qty}</td>
                  <td className="num">{money(i.unitPrice)}</td>
                  <td className="num">{money(i.lineTotal)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <dl className="totals">
            <dt>Total</dt><dd>{money(o.financials.total)}</dd>
            <dt>Insurance estimate ({Math.round(o.financials.insuranceShare * 100)}%)</dt><dd>{money(o.financials.insuranceEstimate)}</dd>
            <dt>Patient estimate</dt><dd>{money(o.financials.patientEstimate)}</dd>
          </dl>
          <p className="muted small">In regions that allow it, these go to Business Central on delivery as a reimbursement (insurer) and a co-payment invoice (patient).</p>
        </Card>

        <Card title="Measurements">
          {o.measurements.length ? (
            <ul className="plain">
              {o.measurements.map((m) => (
                <li key={m.id}><b>{m.name}</b>: {m.value} {m.unit} <span className="muted">{dateTime(m.measuredAt)}</span></li>
              ))}
            </ul>
          ) : <p className="muted">No measurements yet.</p>}
          {editable && <MeasurementForm type={o.type} busy={busy} onSubmit={(m) => act('/measurements', m)} />}
        </Card>

        <Card title="History">
          <ul className="timeline">
            {[...o.events].reverse().map((e) => (
              <li key={e.id}>
                <span className="muted small">{dateTime(e.at)}</span>
                <div>
                  {e.type === 'created' && <>Order created as <b>{STATUS_LABEL[e.status!]}</b></>}
                  {e.type === 'status' && <>Status → <b>{STATUS_LABEL[e.status!]}</b></>}
                  {e.type === 'measurement' && <>Measurement</>}
                  {e.type === 'erp' && <>Business Central</>}
                  {e.note && <span className="muted"> · {e.note}</span>}
                  {e.actor && <div className="muted small">by {e.actor}</div>}
                </div>
              </li>
            ))}
          </ul>
        </Card>
      </div>

      <BusinessCentral order={o} canRetry={can('integration.manage')} onRetry={async (msgId) => {
        try {
          await postJson(`/integration/outbox/${msgId}/retry`, {});
          reload();
        } catch (e) {
          setActionError((e as Error).message);
        }
      }} />
    </>
  );
}

/**
 * UC-04 Deliver device: the CPO records the serial number of each serial-tracked unit, sees exactly what will be
 * sent to Business Central, and confirms. Design: dev/embla/design-dsl/usecases/docs/05-uc04-deliver-device.md.
 */
function DeliveryPanel({ order, busy, onCancel, onDeliver }: {
  order: Order; busy: boolean; onCancel: () => void; onDeliver: (serials: Record<number, string[]>) => void;
}) {
  const tracked = order.items.filter((i) => i.tracking === 'serial');
  const [serials, setSerials] = useState<Record<number, string[]>>(
    Object.fromEntries(tracked.map((i) => [i.id, Array.from({ length: i.qty }, () => '')])),
  );
  const setSerial = (itemId: number, unit: number, value: string) =>
    setSerials({ ...serials, [itemId]: serials[itemId].map((s, u) => (u === unit ? value : s)) });
  const complete = tracked.every((i) => serials[i.id].every((s) => s.trim()));
  const { insuranceEstimate, patientEstimate } = order.financials;

  function submit(e: FormEvent) {
    e.preventDefault();
    onDeliver(serials);
  }

  return (
    <Card title={`Deliver ${order.orderNo}`}>
      <form onSubmit={submit} className="delivery">
        <div className="columns">
          <div>
            <h4>Serial numbers</h4>
            {!tracked.length && <p className="muted">No serial-tracked devices in this order.</p>}
            {tracked.map((i) => (
              <div key={i.id} className="serial-item">
                <b>{i.name}</b> <span className="muted small">{i.itemNo}</span>
                {serials[i.id].map((s, u) => (
                  <label key={u} className="small">Unit {u + 1}
                    <input className="mono" value={s} maxLength={40} required placeholder="Read it off the device"
                      onChange={(e) => setSerial(i.id, u, e.target.value)} autoFocus={u === 0 && i === tracked[0]} />
                  </label>
                ))}
              </div>
            ))}
          </div>
          <div>
            <h4>Goes to Business Central</h4>
            <ol className="bc-preview small">
              {order.items.flatMap((i) => (i.tracking === 'serial'
                ? serials[i.id].map((s, u) => (
                  <li key={`${i.id}-${u}`}>Post Item To Job · {i.itemNo} × 1 · S/N <span className="mono">{s.trim() || '…'}</span></li>))
                : [<li key={i.id}>Post Item To Job · {i.itemNo} × {i.qty}</li>]))}
              {insuranceEstimate > 0 && <li>Job Reimbursement · {order.payer} · {money(insuranceEstimate)}</li>}
              {patientEstimate > 0 && <li>Co-Payment Invoice · patient · {money(patientEstimate)}</li>}
              <li>Complete Job · then BC's Job Queue invoices it</li>
            </ol>
            <p className="muted small">Devices come off stock at the clinic's location in BC. No diagnosis or measurements are sent.</p>
          </div>
        </div>
        <div className="actions">
          <button type="button" onClick={onCancel} disabled={busy}>Back</button>
          <button className="primary" disabled={busy || !complete} data-guide="12b">Confirm delivery</button>
        </div>
      </form>
    </Card>
  );
}

function BusinessCentral({ order, canRetry, onRetry }: { order: Order; canRetry: boolean; onRetry: (messageId: number) => void }) {
  const { jobNo, messages } = order.erp;
  const job = useApi<BcJob>(jobNo ? `/integration/bc/jobs/${jobNo}` : null);
  const lastEvent = order.events.at(-1)?.id;
  const reloadJob = job.reload;
  // Refetch the BC job whenever the order's history moves on.
  useEffect(() => {
    if (jobNo) reloadJob();
  }, [lastEvent, jobNo, reloadJob]);
  // UC-07/UC-08: the CPO orders and scans on BC's own pages, which the EMR is not told about; read the job again now and then.
  useEffect(() => {
    if (!jobNo) return undefined;
    const t = setInterval(reloadJob, 10000);
    return () => clearInterval(t);
  }, [jobNo, reloadJob]);

  return (
    <Card title={`Business Central${jobNo ? ` · Job ${jobNo}` : ''}`}>
      {!messages.length && <p className="muted">Nothing sent to Business Central for this order.</p>}
      <div className="columns">
        {!!messages.length && (
          <div>
            <h4>Messages</h4>
            <table className="grid compact">
              <thead><tr><th>BC API</th><th>Status</th><th className="num">Attempts</th><th>Result / error</th><th></th></tr></thead>
              <tbody>
                {messages.map((m) => (
                  <tr key={m.id}>
                    <td>{MESSAGE_LABEL[m.kind] ?? m.kind}<div className="muted small mono">{String(m.payload.itemNo ?? '')}</div></td>
                    <td><MessagePill status={m.status} /></td>
                    <td className="num">{m.attempts}</td>
                    <td className={m.lastError ? 'error' : ''}>{m.result ?? m.lastError}</td>
                    <td>{m.status === 'failed' && canRetry && <button onClick={() => onRetry(m.id)}>Retry</button>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {jobNo && (
          <div>
            <h4>The job in BC {job.data && <span className="pill">{job.data.status}</span>}</h4>
            {job.data?.status === 'Open' && (
              <PurchasingActions patientId={order.patientId} jobNo={jobNo} size="small" guide={false} status={order.status} />
            )}
            <Status {...job} />
            {job.data && (
              <>
                <div className="facts small">
                  <span><b>Customer</b> {job.data.customerNo}</span>
                  <span><b>Location</b> {job.data.locationCode ?? '—'}</span>
                  <span><b>EMR case</b> {job.data.emrCaseNo ?? '—'}</span>
                  <span><b>Template</b> {job.data.jobTemplate}</span>
                </div>
                <table className="grid compact">
                  <thead><tr><th>Item usage</th><th>Serial / Lot No.</th><th>From</th><th className="num">Qty</th><th className="num">Amount</th></tr></thead>
                  <tbody>
                    {job.data.itemUsage.map((u) => (
                      <tr key={u.id}>
                        <td>{u.itemNo}</td>
                        <td className="mono small">{u.serialNo ?? (u.lotNo ? `Lot ${u.lotNo}` : '—')}</td>
                        <td className="small">{u.source === 'Scan' ? 'Scanned in BC' : 'EMR'}</td>
                        <td className="num">{u.quantity}</td><td className="num">{money(u.amount)}</td>
                      </tr>
                    ))}
                    {!job.data.itemUsage.length && <tr><td colSpan={5} className="muted">None posted yet</td></tr>}
                  </tbody>
                </table>
                <dl className="totals">
                  {job.data.planningLines.map((l) => (
                    <Fragment key={l.id}>
                      <dt>{l.lineType === 'reimbursement' ? 'Reimbursement' : 'Co-payment'} · {l.billTo}{l.invoiceNo && <span className="mono"> · {l.invoiceNo}</span>}</dt>
                      <dd>{money(l.amount)}</dd>
                    </Fragment>
                  ))}
                  <dt>Invoiced</dt><dd>{money(job.data.totals.invoiced)} of {money(job.data.totals.billable)}</dd>
                </dl>
                {job.data.reimbursementLines && (
                  <>
                    <h4>Reimbursement lines (AddJobReimbursement) · billed to {job.data.customerNo}</h4>
                    <table className="grid compact">
                      <thead><tr><th>Code</th><th>Description</th><th className="num">Qty</th><th className="num">Unit price</th><th className="num">Amount</th><th className="num">Calls</th></tr></thead>
                      <tbody>
                        {job.data.reimbursementLines.map((l) => (
                          <tr key={`${l.type}${l.code}`}>
                            <td className="mono">{l.code}</td><td>{l.description}</td><td className="num">{l.quantity}</td>
                            <td className="num">{money(l.unitPrice)}</td><td className="num">{money(l.lineAmount)}</td>
                            <td className="num" title="Each call sends a change in quantity; the line is their sum">{l.calls}</td>
                          </tr>
                        ))}
                        {!job.data.reimbursementLines.length && <tr><td colSpan={6} className="muted">Sent at delivery</td></tr>}
                      </tbody>
                    </table>
                  </>
                )}
                {job.data.amounts && job.data.amounts.emr != null && (
                  <p className={`small ${job.data.amounts.difference ? 'error' : 'muted'}`}>
                    Check (GetJobAmounts): BC {money(job.data.amounts.total)} · EMR {money(job.data.amounts.emr)}
                    {job.data.amounts.difference ? ` · difference ${money(job.data.amounts.difference)}` : ' · they match'}
                    {job.data.payments?.length ? ` · paid ${money(job.data.payments.reduce((s, p) => s + p.paymentAmount, 0))}` : ''}
                  </p>
                )}
                <h4>Purchases in BC</h4>
                <BcPurchaseStatuses jobNo={jobNo} />
              </>
            )}
          </div>
        )}
      </div>
    </Card>
  );
}

function MeasurementForm({ type, busy, onSubmit }: {
  type: OrderType;
  busy: boolean;
  onSubmit: (m: { name: string; value: string; unit: string }) => Promise<boolean>;
}) {
  const presets = MEASUREMENT_PRESETS[type];
  const [name, setName] = useState(presets[0].name);
  const [value, setValue] = useState('');
  const [unit, setUnit] = useState(presets[0].unit);

  const pick = (n: string) => {
    setName(n);
    const p = presets.find((x) => x.name === n);
    if (p) setUnit(p.unit);
  };

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (await onSubmit({ name, value, unit })) setValue('');
  }

  return (
    <form className="inline-form" onSubmit={submit}>
      <input list={`presets-${type}`} value={name} onChange={(e) => pick(e.target.value)} placeholder="Measurement" required />
      <datalist id={`presets-${type}`}>{presets.map((p) => <option key={p.name} value={p.name} />)}</datalist>
      <input className="short" value={value} onChange={(e) => setValue(e.target.value)} placeholder="Value" required />
      <input className="short" value={unit} onChange={(e) => setUnit(e.target.value)} placeholder="Unit" />
      <button disabled={busy}>Add</button>
    </form>
  );
}
