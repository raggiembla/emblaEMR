import { useMemo, useState, type ReactNode } from 'react';
import { Link, NavLink, Route, Routes, useParams } from 'react-router';
import { useApi } from '../api';
import { BC_URL } from '../bc';
import { BcJobItems, BcPurchaseStatuses, PurchasingActions, PurchasingFrame, purchasingLink } from '../BcPurchases';
import { Card, Status, Tags } from '../components';
import { date, money } from '../format';
import { useDoneSteps } from '../guideDone';
import PatientOrders from './PatientOrders';
import MedicalHistoryForm from './MedicalHistory';
import { useSession } from '../session';
import type { Billing, Condition, Encounter, Observation, Patient, Procedure } from '../types';

// Nymbl mock-up: the patient screen (30.11.2026, from a screenshot of Nymbl's "Patient Summary"). Left: profile with
// the actions (Send Message, New Task, Audit History, Quick Order), balances and the patient's prescriptions with
// progress. Right: Nymbl's tabs and the summary. Most actions here lead on to Purchasing and Business Central, so the
// tabs that do are marked BC, and every prescription and PO shows its BC state. Better than the screenshot: the
// prescription list shows the BC job, incomplete sections link to the prescription, and the tabs that Nymbl has but
// the mock-up does not are shown greyed instead of hidden.

interface Obs { value: string; units: string; date: string }
interface Rx {
  id: string; orderNo: string; name: string; type: string; status: string; statusLabel: string; progress: number;
  practitioner: string | null; createdAt: string; deliveredAt: string | null; deliveryAt: string | null; total: number;
  claim: { id: number; status: string } | null; sentToBilling: boolean; incomplete: string[];
  bc: { jobNo: string | null; state: 'failed' | 'pending' | 'open' | 'none' };
  hcpcs: string[];
}
interface PatientPo {
  id: string; poNo: string; dateOrdered: string | null; createdAt: string; manualStatus: string; bcStatus: string; bcState: string | null;
  lines: number; total: number; items: string | null; bcPoNos: string | null;
}
interface ItemRow { id: number; orderId: string; orderNo: string; itemNo: string; name: string; hcpcs: string | null; qty: number; deliveredAt: string | null; jobNo: string | null; serials: string[] }
interface Overview {
  height: Obs | null; weight: Obs | null; lastVisit: string | null; referringPhysician: string | null;
  balances: { insurance: number; patient: number; remaining: number; paid: number } | null;
  prescriptions: Rx[] | null; purchaseOrders: PatientPo[] | null; itemHistory: ItemRow[] | null;
  appointments: { id: number; start: string; type: string; status: string; provider: string }[];
  activityCount: number;
}

// Nymbl's tabs, in Nymbl's order. path null = in Nymbl, not in the mock-up. bc = leads on to Purchasing / Business Central.
const TABS: { path: string | null; label: string; perm?: string; bc?: boolean }[] = [
  { path: '', label: 'Patient Summary' },
  { path: 'personal', label: 'Personal Information' },
  { path: null, label: 'Forms' },
  { path: null, label: 'Contacts' },
  { path: null, label: 'Insurance' },
  { path: 'history', label: 'Medical History', perm: 'clinical.read' },
  { path: 'orders', label: 'Work in Progress', perm: 'orders.read', bc: true },
  { path: 'billing', label: 'Transaction History', perm: 'billing.read', bc: true },
  { path: null, label: 'Notes' },
  { path: 'appointments', label: 'Appointments' },
  { path: null, label: 'Files and Documents' },
  { path: 'purchase-orders', label: 'Purchase Orders', perm: 'orders.read', bc: true },
  { path: 'purchasing', label: 'Purchasing', perm: 'orders.read', bc: true },
  { path: null, label: 'Custom Fabrication' },
  { path: null, label: 'Checklist' },
  { path: null, label: 'Outcome Measures' },
  { path: 'visits', label: 'Visits' },
  { path: 'item-history', label: 'Item History', perm: 'orders.read', bc: true },
  { path: 'measurements', label: 'Measurements', perm: 'clinical.read' },
];

const feet = (cm: number) => { const inches = Math.round(cm / 2.54); return `${Math.floor(inches / 12)}' ${inches % 12}"`; };
const BC_LABEL = { failed: 'BC failed', pending: 'Sending to BC', open: 'BC job', none: 'Not in BC' } as const;

export default function PatientChart() {
  const { id } = useParams();
  const { can } = useSession();
  const { data: p, error, loading } = useApi<Patient>(`/patients/${id}`);
  const ov = useApi<Overview>(id ? `/patients/${id}/overview` : null);
  const done = useDoneSteps(); // demo: after step 11 the prescription's name is the way to 12a
  if (!p) return <Status error={error} loading={loading} />;
  const base = `/patients/${p.id}`;
  const o = ov.data;
  const who = encodeURIComponent(`${p.firstName} ${p.lastName}`);
  // Quick Order goes to BC's New order for the newest prescription that has an open BC job and is not delivered.
  const openJob = o?.prescriptions?.find((rx) => rx.bc.jobNo && !rx.deliveredAt)?.bc.jobNo ?? null;

  return (
    <>
      <h1 className="page-title">{p.firstName} {p.lastName}</h1>
      <div className="crumbs">
        <span className="crumb-home">⌂ Clinic</span>
        <span className="muted">›</span><Link to="/patients">Patients</Link>
        <span className="muted">›</span><span>Patient #{p.patientNo ?? p.mrn}</span>
      </div>
      <div className="pc-layout">
        <aside className="pc-left">
          <section className="pc-profile">
            <div className="pc-avatar" aria-hidden>{p.firstName[0]}{p.lastName[0]}</div>
            <h2>{p.firstName} {p.lastName}</h2>
            {p.preferredName && <div className="muted">(Nickname: {p.preferredName})</div>}
            <div>DOB: {p.birthDate} (Age: {p.age})</div>
            <div>Primary Branch: {p.primaryBranch}</div>
            {p.primaryPractitioner && <div className="muted small">Practitioner: {p.primaryPractitioner}</div>}
            <div className="pc-tags"><Tags tags={p.tags} /></div>
            <div className="pc-actions">
              {can('patients.write') && <Link className="pc-btn green" to={`/crm/add?patient=${p.id}&name=${who}&type=Email`}>✉ Send Message</Link>}
              {can('patients.write') && <Link className="pc-btn blue" to={`/crm/add?patient=${p.id}&name=${who}&type=Phone%20Call&followUp=7`}>＋ New Task</Link>}
              {can('audit.read') && <Link className="pc-btn red" to={`/audit?patient=${encodeURIComponent(p.mrn)}`}>↺ Audit History</Link>}
              {can('orders.write') && (openJob
                ? <Link className="pc-btn orange" to={purchasingLink(p.id, openJob, 'order')} title={`Order devices for the latest open prescription (BC job ${openJob})`}>⚡ Quick Order</Link>
                : <Link className="pc-btn orange" to={`/purchasing/new?patient=${p.id}`} title="New purchase order for this patient: goes to Business Central">⚡ Quick Order</Link>)}
            </div>
          </section>

          {o?.balances && (
            <section className="pc-balances">
              <div><span>Insurance Balance</span><b>{money(o.balances.insurance)}</b></div>
              <div><span>Patient Balance</span><b>{money(o.balances.patient)}</b></div>
              <div><span>Total Remaining Balance</span><b>{money(o.balances.remaining)}</b></div>
              <div><span>Total Paid</span><b>{money(o.balances.paid)}</b></div>
              <div><span>Patient Credit</span><a href={BC_URL} target="_blank" rel="noreferrer">in BC ↗</a></div>
              <div><span>Sent To Collections</span><a href={BC_URL} target="_blank" rel="noreferrer">in BC ↗</a></div>
              <p>Estimates from the claims. Credit and collections are on the customer ledger in Business Central.</p>
            </section>
          )}

          {o?.prescriptions && (
            <section className="pc-rx">
              <div className="pc-rx-head">
                <h3>Patient <span>Prescriptions</span></h3>
                {can('orders.write') && <Link className="pc-btn navy" to={`${base}/orders?new=1`} data-guide="2a">New Prescription</Link>}
              </div>
              {!o.prescriptions.length && <p className="muted">No prescriptions yet.</p>}
              {o.prescriptions.map((rx) => (
                <div key={rx.id} className="pc-rx-item">
                  <Link to={`/orders/${rx.id}`} className="pc-rx-name"
                    {...(done.has('11c') && rx.id === o.prescriptions?.find((r) => r.bc.jobNo && !r.deliveredAt)?.id
                      ? { 'data-guide': '12a', 'data-guide-nodone': '' } : {})}>
                    {rx.progress === 100 && '✔ '}{rx.name} (Rx {rx.orderNo}{rx.claim ? `, Claim #${rx.claim.id}` : ''})
                  </Link>
                  <div className={`pc-rx-status s-${rx.claim?.status ?? rx.status}`}>{rx.statusLabel}</div>
                  <div className="pc-rx-line">
                    <span className="small">{rx.deliveredAt ? `DOS: ${date(rx.deliveredAt)}` : `Created ${date(rx.createdAt)}`}</span>
                    <span className={`pc-bc ${rx.bc.state}`} title={rx.bc.jobNo ? `Business Central job ${rx.bc.jobNo}` : BC_LABEL[rx.bc.state]}>
                      {rx.bc.jobNo ?? BC_LABEL[rx.bc.state]}
                    </span>
                  </div>
                  <div className="pc-progress" title={`${rx.progress}%`}>
                    <div style={{ width: `${rx.progress}%` }} /><span>{rx.progress}%</span>
                  </div>
                  {rx.deliveryAt && !rx.deliveredAt && <div className="pc-projected">Projected Delivery: {rx.deliveryAt.slice(0, 10)}</div>}
                  {rx.bc.jobNo && (
                    <div className="pc-order-bc">
                      <PurchasingActions patientId={p.id} jobNo={rx.bc.jobNo} open={!rx.deliveredAt} size="small" hcpcs={rx.hcpcs} status={rx.status}
                        guide={rx.id === o.prescriptions?.find((r) => r.bc.jobNo && !r.deliveredAt)?.id} />
                      <BcPurchaseStatuses jobNo={rx.bc.jobNo} compact />
                      <BcJobItems jobNo={rx.bc.jobNo} />
                    </div>
                  )}
                </div>
              ))}
            </section>
          )}
        </aside>

        <div className="pc-right">
          <nav className="pc-tabs">
            {TABS.map((t) => (t.path === null
              ? <span key={t.label} className="pc-tab-na" title="In Nymbl; not in the mock-up">{t.label}</span>
              : (!t.perm || can(t.perm)) && (
                <NavLink key={t.label} to={t.path ? `${base}/${t.path}` : base} end>
                  {t.label}{t.bc && <sup className="pc-tab-bc" title="Leads on to Purchasing / Business Central">BC</sup>}
                </NavLink>
              )))}
          </nav>
          <div className="pc-panel">
            <Routes>
              <Route index element={<Summary p={p} ov={ov} />} />
              <Route path="personal" element={<Personal p={p} />} />
              <Route path="history" element={<MedicalHistory id={p.id} />} />
              <Route path="visits" element={<Visits id={p.id} />} />
              <Route path="measurements" element={<Measurements id={p.id} />} />
              <Route path="orders" element={<PatientOrders id={p.id} tags={p.tags} />} />
              <Route path="billing" element={<BillingTab id={p.id} />} />
              <Route path="appointments" element={<Appointments ov={o} />} />
              <Route path="purchase-orders" element={<PurchaseOrders ov={o} patientId={p.id} />} />
              <Route path="item-history" element={<ItemHistory ov={o} />} />
              <Route path="purchasing" element={o ? <PurchasingFrame jobs={(o.prescriptions ?? []).filter((rx) => rx.bc.jobNo)
                .map((rx) => ({ jobNo: rx.bc.jobNo as string, label: `${rx.name} (Rx ${rx.orderNo})`, delivered: !!rx.deliveredAt, hcpcs: rx.hcpcs,
                  orderId: rx.id, orderNo: rx.orderNo }))} /> : <Status error={ov.error} loading={ov.loading} />} />
            </Routes>
          </div>
        </div>
      </div>
    </>
  );
}

function Field({ label, children, wide }: { label: string; children: ReactNode; wide?: boolean }) {
  return <label className={`pc-field${wide ? ' wide' : ''}`}><span>{label}</span><div>{children || <span className="muted">—</span>}</div></label>;
}

function Summary({ p, ov }: { p: Patient; ov: ReturnType<typeof useApi<Overview>> }) {
  const o = ov.data;
  const rx = o?.prescriptions ?? [];
  const h = o?.height ? Number(o.height.value) : null;
  const w = o?.weight ? Number(o.weight.value) : null;
  const critical = [
    p.deathDate && `Patient deceased ${date(p.deathDate)}`,
    p.status === 'inactive' && 'Patient is inactive',
    ...rx.filter((r) => r.bc.state === 'failed').map((r) => `Rx ${r.orderNo}: the Business Central job failed (see Integration)`),
  ].filter(Boolean) as string[];
  return (
    <>
      <Status {...ov} />
      <h3 className="pc-h">Critical Messages</h3>
      {critical.length ? <ul className="pc-critical">{critical.map((c) => <li key={c}>{c}</li>)}</ul> : <p className="muted small">None</p>}
      <h3 className="pc-h">Patient Summary</h3>
      <div className="pc-fields">
        <Field label="Patient ID">{p.patientNo ?? p.mrn}</Field>
        <Field label="Patient Name" wide>{p.lastName}, {p.firstName}</Field>
        <Field label="Date of Birth">{p.birthDate}</Field>
        <Field label="Height">{h ? `${feet(h)} · ${Math.round(h)} cm` : null}</Field>
        <Field label="Weight">{w ? `${Math.round(w * 2.20462)} lbs · ${Math.round(w)} kg` : null}</Field>
        <Field label="Phone Number">{p.phones.cell ?? p.phones.home ?? p.phones.work}</Field>
        <Field label="Most Recent Prescription" wide>{rx[0] ? <Link to={`/orders/${rx[0].id}`}>{rx[0].name}</Link> : null}</Field>
        <Field label="Primary Insurance" wide>{p.insurance}</Field>
        <Field label="Referring Physician" wide>{o?.referringPhysician}</Field>
        <Field label="Most Recent Visit">{o?.lastVisit ? date(o.lastVisit) : null}</Field>
        <Field label="Active">{p.status === 'active' ? '☑ Active' : '☐ Inactive'}</Field>
        <Field label="Patient Deceased">{p.deathDate ? `☑ ${date(p.deathDate)}` : '☐ No'}</Field>
      </div>
      {o?.prescriptions && (
        <>
          <h3 className="pc-h">Prescription Summary</h3>
          <table className="grid pc-rx-table">
            <thead><tr><th>Rx Date</th><th>Rx Name</th><th>Practitioner</th><th>Incomplete Sections</th><th>Sent to Billing</th><th>Business Central</th></tr></thead>
            <tbody>
              {rx.map((r) => (
                <tr key={r.id}>
                  <td>{date(r.createdAt)}</td>
                  <td><Link to={`/orders/${r.id}`}>{r.name}</Link> <span className="muted small">{r.orderNo}</span></td>
                  <td>{r.practitioner}</td>
                  <td className="small">{r.incomplete.join(', ') || <span className="muted">—</span>}</td>
                  <td>{r.sentToBilling ? 'Yes' : 'No'}</td>
                  <td><span className={`pc-bc ${r.bc.state}`}>{r.bc.jobNo ?? BC_LABEL[r.bc.state]}</span></td>
                </tr>
              ))}
              {!rx.length && <tr><td colSpan={6} className="muted">No prescriptions.</td></tr>}
            </tbody>
          </table>
        </>
      )}
    </>
  );
}

function Personal({ p }: { p: Patient }) {
  return (
    <div className="pc-fields">
      <Field label="Last name">{p.lastName}</Field>
      <Field label="First name">{p.firstName}</Field>
      <Field label="Middle name">{p.middleName}</Field>
      <Field label="Nickname">{p.preferredName}</Field>
      <Field label="Patient #">{p.patientNo}</Field>
      <Field label="MRN">{p.mrn}</Field>
      <Field label="Date of Birth">{p.birthDate} ({p.age} y)</Field>
      <Field label="Sex">{p.gender}</Field>
      <Field label="Marital status">{p.maritalStatus}</Field>
      <Field label="Address" wide>{p.address}</Field>
      <Field label="Cell">{p.phones.cell}</Field>
      <Field label="Home">{p.phones.home}</Field>
      <Field label="Work">{p.phones.work}</Field>
      <Field label="Email" wide>{p.email}</Field>
      <Field label="SSN">{p.ssn}</Field>
      <Field label="Hospital ID">{p.hospitalId}</Field>
      <Field label="Employment">{p.employment}</Field>
      <Field label="Primary Branch">{p.primaryBranch}</Field>
      <Field label="Primary Practitioner">{p.primaryPractitioner}</Field>
      <Field label="Race / ethnicity">{p.race} / {p.ethnicity}</Field>
    </div>
  );
}

function Appointments({ ov }: { ov: Overview | null }) {
  if (!ov) return null;
  return (
    <>
      <div className="toolbar"><Link to="/appointments/calendar">Open the calendar</Link></div>
      <table className="grid">
        <thead><tr><th>When</th><th>Type</th><th>Provider</th><th>Status</th></tr></thead>
        <tbody>
          {ov.appointments.map((a) => <tr key={a.id}><td>{a.start.replace('T', ' ')}</td><td>{a.type}</td><td>{a.provider}</td><td>{a.status.replace('_', ' ')}</td></tr>)}
          {!ov.appointments.length && <tr><td colSpan={4} className="muted">No appointments.</td></tr>}
        </tbody>
      </table>
    </>
  );
}

function PurchaseOrders({ ov, patientId }: { ov: Overview | null; patientId: string }) {
  const { can } = useSession();
  if (!ov?.purchaseOrders) return null;
  return (
    <>
      <div className="toolbar">
        {can('orders.write') && <Link className="pc-btn orange" to={`/purchasing/new?patient=${patientId}`}>⚡ Quick Order</Link>}
        <span className="muted small">Purchase orders with a line for this patient. Each is sent to Business Central as an Order Item Request.</span>
      </div>
      <table className="grid">
        <thead><tr><th>PO #</th><th>Ordered</th><th>Items</th><th className="num">Lines</th><th className="num">Total</th><th>Business Central</th></tr></thead>
        <tbody>
          {ov.purchaseOrders.map((po) => (
            <tr key={po.id}>
              <td><Link to={`/purchasing/orders/${po.id}`}>{po.poNo}</Link></td>
              <td>{po.dateOrdered ?? date(po.createdAt)}</td>
              <td className="small">{po.items}</td>
              <td className="num">{po.lines}</td>
              <td className="num">{money(po.total)}</td>
              <td><span className={`pc-bc ${po.bcStatus === 'failed' ? 'failed' : po.bcStatus === 'sent' ? 'open' : 'pending'}`}>
                {po.bcStatus === 'sent' ? (po.bcState ?? 'Sent') : po.bcStatus}{po.bcPoNos ? ` · ${po.bcPoNos}` : ''}
              </span></td>
            </tr>
          ))}
          {!ov.purchaseOrders.length && <tr><td colSpan={6} className="muted">No purchase orders for this patient.</td></tr>}
        </tbody>
      </table>
    </>
  );
}

function ItemHistory({ ov }: { ov: Overview | null }) {
  if (!ov?.itemHistory) return null;
  return (
    <>
      <p className="muted small">Devices and components delivered to the patient. Serial numbers are posted to the Business Central job as usage.</p>
      <table className="grid">
        <thead><tr><th>Delivered</th><th>Item</th><th>HCPCS</th><th className="num">Qty</th><th>Serial no.</th><th>Rx</th><th>BC job</th></tr></thead>
        <tbody>
          {ov.itemHistory.map((i) => (
            <tr key={i.id}>
              <td>{i.deliveredAt ? date(i.deliveredAt) : '—'}</td>
              <td>{i.itemNo} · {i.name}</td>
              <td className="mono">{i.hcpcs}</td>
              <td className="num">{i.qty}</td>
              <td className="mono">{i.serials.join(', ') || '—'}</td>
              <td><Link to={`/orders/${i.orderId}`}>{i.orderNo}</Link></td>
              <td className="mono">{i.jobNo ?? '—'}</td>
            </tr>
          ))}
          {!ov.itemHistory.length && <tr><td colSpan={7} className="muted">Nothing delivered yet.</td></tr>}
        </tbody>
      </table>
    </>
  );
}

// Latest value per measurement that a clinician typically looks at first, by code
// (LOINC for vitals, SNOMED for the Cobb angle). Synthea leaves the Cobb angle unit blank.
const VITALS: { code: string; label: string; unit?: string }[] = [
  { code: '8302-2', label: 'Height' },
  { code: '29463-7', label: 'Weight' },
  { code: '39156-5', label: 'BMI' },
  { code: '285285000', label: 'Cobb angle', unit: '°' },
];

function MedicalHistory({ id }: { id: string }) {
  const conditions = useApi<Condition[]>(`/patients/${id}/conditions`);
  const obs = useApi<Observation[]>(`/patients/${id}/observations`);
  const latest = useMemo(
    () =>
      VITALS.flatMap((v) => {
        const o = obs.data?.find((x) => x.code === v.code);
        return o ? [{ ...o, description: v.label, units: o.units || v.unit || '' }] : [];
      }),
    [obs.data],
  );
  const active = conditions.data?.filter((c) => c.active && !c.description.includes('(finding)')) ?? [];
  return (
    <>
      <MedicalHistoryForm id={id} />
      <details className="mh-record">
        <summary>From the clinical record: problems, measurements, conditions and procedures</summary>
      <div className="columns">
        <Card title="Active problems">
          <Status {...conditions} />
          <ul className="plain">
            {active.map((c) => (
              <li key={c.code + c.onset}>{c.description} <span className="muted">since {date(c.onset)}</span> <Tags tags={[c.tag]} /></li>
            ))}
            {conditions.data && !active.length && <li className="muted">None</li>}
          </ul>
        </Card>
        <Card title="Latest measurements">
          <Status {...obs} />
          <ul className="plain">
            {latest.map((o) => (
              <li key={o.code}><b>{o.description}</b>: {o.value} {o.units} <span className="muted">{date(o.date)}</span></li>
            ))}
          </ul>
        </Card>
      </div>
      <h3 className="pc-h">Conditions</h3>
      <Conditions data={conditions.data} />
      <h3 className="pc-h">Procedures</h3>
      <Procedures id={id} />
      </details>
    </>
  );
}

function Visits({ id }: { id: string }) {
  const { data, error, loading } = useApi<Encounter[]>(`/patients/${id}/encounters`);
  return (
    <>
      <Status error={error} loading={loading} />
      <table className="grid">
        <thead><tr><th>Date</th><th>Type</th><th>Visit</th><th>Reason</th><th>Location</th><th>Provider</th></tr></thead>
        <tbody>
          {data?.map((e) => (
            <tr key={e.id}>
              <td>{date(e.start)}</td><td>{e.class}</td><td>{e.description}</td>
              <td>{e.reason}</td><td>{e.organization}</td><td>{e.provider?.replace(/\d+/g, '')}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </>
  );
}

function Conditions({ data }: { data: Condition[] | null }) {
  return (
    <table className="grid">
      <thead><tr><th>Condition</th><th>SNOMED</th><th>Onset</th><th>Resolved</th><th></th></tr></thead>
      <tbody>
        {data?.map((c) => (
          <tr key={c.code + c.onset} className={c.active ? '' : 'inactive'}>
            <td>{c.description}</td><td className="mono">{c.code}</td>
            <td>{date(c.onset)}</td><td>{c.resolved ? date(c.resolved) : 'Active'}</td><td><Tags tags={[c.tag]} /></td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function Procedures({ id }: { id: string }) {
  const { data, error, loading } = useApi<Procedure[]>(`/patients/${id}/procedures`);
  return (
    <>
      <Status error={error} loading={loading} />
      <table className="grid">
        <thead><tr><th>Date</th><th>Procedure</th><th>SNOMED</th><th>Reason</th><th className="num">Cost</th><th></th></tr></thead>
        <tbody>
          {data?.map((x, i) => (
            <tr key={i}>
              <td>{date(x.date)}</td><td>{x.description}</td><td className="mono">{x.code}</td>
              <td>{x.reason}</td><td className="num">{x.cost != null ? money(x.cost) : ''}</td><td><Tags tags={[x.tag]} /></td>
            </tr>
          ))}
        </tbody>
      </table>
    </>
  );
}

function Measurements({ id }: { id: string }) {
  const { data, error, loading } = useApi<Observation[]>(`/patients/${id}/observations`);
  const [category, setCategory] = useState('');
  const categories = useMemo(() => [...new Set(data?.map((o) => o.category).filter(Boolean))].sort(), [data]);
  const rows = data?.filter((o) => !category || o.category === category);
  return (
    <>
      <Status error={error} loading={loading} />
      <div className="toolbar">
        <select value={category} onChange={(e) => setCategory(e.target.value)}>
          <option value="">All categories</option>
          {categories.map((c) => <option key={c} value={c}>{c}</option>)}
        </select>
        {rows && <span className="muted">{rows.length} results (latest 1000)</span>}
      </div>
      <table className="grid">
        <thead><tr><th>Date</th><th>Category</th><th>Measurement</th><th>Value</th></tr></thead>
        <tbody>
          {rows?.map((o, i) => (
            <tr key={i}>
              <td>{date(o.date)}</td><td>{o.category}</td><td>{o.description}</td><td>{o.value} {o.units}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </>
  );
}

function BillingTab({ id }: { id: string }) {
  const { data, error, loading } = useApi<Billing>(`/patients/${id}/billing`);
  return (
    <>
      <Status error={error} loading={loading} />
      <p className="muted small">Visit billing history. In the Business Central option, the patient's ledger (invoices, payments, credit) is in BC: <a href={BC_URL} target="_blank" rel="noreferrer">open BC ↗</a></p>
      {data && (
        <div className="stats">
          <div className="stat"><strong>{money(data.totals.billed)}</strong>Billed</div>
          <div className="stat"><strong>{money(data.totals.insurancePaid)}</strong>Paid by insurance</div>
          <div className="stat"><strong>{money(data.totals.patientResponsibility)}</strong>Patient responsibility</div>
        </div>
      )}
      <table className="grid">
        <thead><tr><th>Date</th><th>Visit</th><th>Payer</th><th className="num">Billed</th><th className="num">Insurance</th><th className="num">Patient</th></tr></thead>
        <tbody>
          {data?.lines.map((l) => (
            <tr key={l.encounterId}>
              <td>{date(l.date)}</td><td>{l.description}</td><td>{l.payer}</td>
              <td className="num">{money(l.billed)}</td><td className="num">{money(l.insurancePaid)}</td>
              <td className="num">{money(l.patientResponsibility)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </>
  );
}
