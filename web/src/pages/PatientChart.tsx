import { useMemo, useState } from 'react';
import { Link, Navigate, NavLink, Route, Routes, useParams } from 'react-router';
import { useApi } from '../api';
import { Card, Status, Tags } from '../components';
import { date, money } from '../format';
import PatientOrders from './PatientOrders';
import { useSession } from '../session';
import type { Billing, Condition, Encounter, Observation, Patient, Procedure } from '../types';

// Tab path, label, and the permission it needs. The API enforces the same permissions; hiding is for convenience.
const TABS = [
  ['', 'Summary', 'clinical.read'],
  ['visits', 'Visits', 'patients.read'],
  ['conditions', 'Conditions', 'clinical.read'],
  ['procedures', 'Procedures', 'clinical.read'],
  ['measurements', 'Measurements', 'clinical.read'],
  ['orders', 'Orders', 'orders.read'],
  ['billing', 'Billing', 'billing.read'],
] as const;

export default function PatientChart() {
  const { id } = useParams();
  const { can } = useSession();
  const { data: p, error, loading } = useApi<Patient>(`/patients/${id}`);
  if (!p) return <Status error={error} loading={loading} />;
  const base = `/patients/${p.id}`;

  return (
    <>
      <Link to="/patients" className="back">← Patients</Link>
      <header className="chart-header">
        <div>
          <h1>
            {p.lastName}, {p.firstName}
            {p.deathDate && <span className="tag tag-deceased">Deceased {date(p.deathDate)}</span>}
          </h1>
          <div className="facts">
            {p.patientNo && <span><b>Patient #</b> {p.patientNo}</span>}
            <span><b>MRN</b> {p.mrn}</span>
            {p.preferredName && <span><b>Preferred</b> {p.preferredName}</span>}
            <span><b>DOB</b> {p.birthDate} ({p.age} y)</span>
            <span><b>Sex</b> {p.gender}</span>
            <span><b>Branch</b> {p.primaryBranch}</span>
            {p.primaryPractitioner && <span><b>Practitioner</b> {p.primaryPractitioner}</span>}
            <span><b>Status</b> {p.status === 'active' ? 'Active' : 'Inactive'}</span>
            <span><b>Insurance</b> {p.insurance}</span>
            <span><b>Address</b> {p.address}</span>
            {p.phones.cell && <span><b>Cell</b> {p.phones.cell}</span>}
            {p.phones.home && <span><b>Home</b> {p.phones.home}</span>}
            {p.email && <span><b>Email</b> {p.email}</span>}
            {p.ssn && <span><b>ID</b> {p.ssn}</span>}
            {p.hospitalId && <span><b>Hospital ID</b> {p.hospitalId}</span>}
          </div>
        </div>
        <div><Tags tags={p.tags} /></div>
      </header>
      <nav className="tabs">
        {TABS.filter(([, , perm]) => can(perm)).map(([path, label]) => (
          <NavLink key={path} to={path ? `${base}/${path}` : base} end>{label}</NavLink>
        ))}
      </nav>
      <Routes>
        <Route index element={can('clinical.read') ? <Summary id={p.id} /> : <Navigate to="visits" replace />} />
        <Route path="visits" element={<Visits id={p.id} />} />
        <Route path="conditions" element={<Conditions id={p.id} />} />
        <Route path="procedures" element={<Procedures id={p.id} />} />
        <Route path="measurements" element={<Measurements id={p.id} />} />
        <Route path="orders" element={<PatientOrders id={p.id} tags={p.tags} />} />
        <Route path="billing" element={<BillingTab id={p.id} />} />
      </Routes>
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

function Summary({ id }: { id: string }) {
  const conditions = useApi<Condition[]>(`/patients/${id}/conditions`);
  const visits = useApi<Encounter[]>(`/patients/${id}/encounters`);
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
      <Card title="Recent visits">
        <Status {...visits} />
        <ul className="plain">
          {visits.data?.slice(0, 6).map((e) => (
            <li key={e.id}>{date(e.start)} · {e.description} <span className="muted">({e.class})</span></li>
          ))}
        </ul>
      </Card>
    </div>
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

function Conditions({ id }: { id: string }) {
  const { data, error, loading } = useApi<Condition[]>(`/patients/${id}/conditions`);
  return (
    <>
      <Status error={error} loading={loading} />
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
    </>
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
