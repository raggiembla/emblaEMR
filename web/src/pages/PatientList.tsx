import { useMemo } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { useApi } from '../api';
import { Card, Status, Tags } from '../components';
import { useSession } from '../session';
import { demoPatientNo } from '../demo';
import type { PatientSummary } from '../types';

// Show-off for demos (switch in ../demo.ts): the patient with the most to show pulses in the list.
const DEMO_PATIENT = demoPatientNo();

// UC-02 Find patient. Laid out like Nymbl's "All Patients". Design and requirements:
// dev/embla/design-dsl/usecases/docs/03-uc02-find-patient.md. Search and status filter run on the server; the
// practitioner filter, sorting and paging run here. Filters live in the URL, so a filtered list can be shared.

const GENDER_LABEL: Record<string, string> = { F: 'Female', M: 'Male' };
const PAGE_SIZES = [25, 50, 100];

type SortKey = 'patientNo' | 'name' | 'gender' | 'birthDate' | 'primaryBranch' | 'status';
const COLUMNS: [SortKey | null, string][] = [
  ['patientNo', 'Patient #'], ['name', 'Name'], ['gender', 'Sex'], ['birthDate', 'Date of birth'],
  ['primaryBranch', 'Primary branch'], [null, 'Primary practitioner'], ['status', 'Status'],
];

function sortValue(p: PatientSummary, key: SortKey): string | number {
  if (key === 'patientNo') return p.patientNo ?? 0;
  if (key === 'name') return `${p.lastName}, ${p.firstName}`.toLowerCase();
  return String(p[key] ?? '');
}

export default function PatientList() {
  const [params, setParams] = useSearchParams();
  const q = params.get('q') ?? '';
  const status = params.get('status') ?? 'active';
  const practitioner = params.get('practitioner') ?? '';
  const op = params.get('op') === 'true';
  const sort = (params.get('sort') ?? 'patientNo') as SortKey;
  const desc = (params.get('dir') ?? 'desc') === 'desc';
  const size = Number(params.get('size') ?? 100);
  const page = Number(params.get('page') ?? 1);
  const navigate = useNavigate();
  const { can } = useSession();
  const { data, error, loading } = useApi<PatientSummary[]>(
    `/patients?q=${encodeURIComponent(q)}&status=${status}&op=${op}`,
  );

  const update = (next: Record<string, string | null>, keepPage = false) => {
    const p = new URLSearchParams(params);
    for (const [k, v] of Object.entries(next)) (v ? p.set(k, v) : p.delete(k));
    if (!keepPage) p.delete('page');
    setParams(p, { replace: true });
  };

  const practitioners = useMemo(
    () => [...new Set((data ?? []).map((p) => p.primaryPractitioner).filter((x): x is string => !!x))].sort(),
    [data],
  );
  const rows = useMemo(() => {
    let list = data ?? [];
    if (practitioner === 'none') list = list.filter((p) => !p.primaryPractitioner);
    else if (practitioner) list = list.filter((p) => p.primaryPractitioner === practitioner);
    return [...list].sort((a, b) => {
      const x = sortValue(a, sort), y = sortValue(b, sort);
      return (x < y ? -1 : x > y ? 1 : 0) * (desc ? -1 : 1);
    });
  }, [data, practitioner, sort, desc]);
  const pages = Math.max(1, Math.ceil(rows.length / size));
  const current = Math.min(page, pages);
  const shown = rows.slice((current - 1) * size, current * size);

  const sortBy = (key: SortKey) => update({ sort: key, dir: sort === key && !desc ? 'desc' : 'asc' });
  const arrow = (key: SortKey) => (sort === key ? (desc ? ' ↓' : ' ↑') : ' ⇅');

  return (
    <>
      <div className="toolbar">
        <div>
          <h1>All patients</h1>
          <p className="muted">Overview of patient demographic information</p>
        </div>
        <span style={{ flex: 1 }} />
        {can('patients.write') && <button className="primary" onClick={() => navigate('/patients/new')}>+ New patient</button>}
      </div>

      <Card>
        <div className="filters">
          <label style={{ gridColumn: '1 / -1' }}>Search
            <input type="search" placeholder="Name, patient #, MRN or phone…" value={q}
              onChange={(e) => update({ q: e.target.value })} />
          </label>
          <label>Filter by status
            <select value={status} onChange={(e) => update({ status: e.target.value === 'active' ? null : e.target.value })}>
              <option value="active">Active</option>
              <option value="inactive">Inactive</option>
              <option value="all">All</option>
            </select>
          </label>
          <label>Filter by primary practitioner
            <select value={practitioner} onChange={(e) => update({ practitioner: e.target.value })}>
              <option value="">All</option>
              <option value="none">None assigned</option>
              {practitioners.map((x) => <option key={x}>{x}</option>)}
            </select>
          </label>
          <label>O&amp;P
            <select value={op ? 'true' : ''} onChange={(e) => update({ op: e.target.value })}>
              <option value="">All patients</option>
              <option value="true">O&amp;P patients only</option>
            </select>
          </label>
        </div>
      </Card>

      <Status error={error} loading={loading} />
      {data && (
        <>
          <p className="muted">Showing <b>{shown.length}</b> of <b>{rows.length}</b> patients</p>
          <table className="grid clickable">
            <thead>
              <tr>
                {COLUMNS.map(([key, label]) => key
                  ? <th key={label} className="sortable" onClick={() => sortBy(key)}>{label}{arrow(key)}</th>
                  : <th key={label}>{label}</th>)}
              </tr>
            </thead>
            <tbody>
              {shown.map((p) => (
                <tr key={p.id} className={p.patientNo === DEMO_PATIENT ? 'demo-pick' : p.status === 'inactive' ? 'inactive' : undefined}
                  onClick={() => navigate(`/patients/${p.id}`)}
                  title={p.patientNo === DEMO_PATIENT ? 'This is the one. Click me!' : undefined}>
                  <td className="mono">{p.patientNo ?? '—'}</td>
                  <td>
                    <Link to={`/patients/${p.id}`} onClick={(e) => e.stopPropagation()}>
                      {p.patientNo === DEMO_PATIENT ? <span className="shimmer">{p.lastName}, {p.firstName}</span> : <>{p.lastName}, {p.firstName}</>}
                    </Link>
                    {p.patientNo === DEMO_PATIENT && <span className="demo-badge">★ Demo pick</span>}
                    {p.preferredName && <span className="muted"> ({p.preferredName})</span>}
                    {' '}<Tags tags={p.tags} />
                  </td>
                  <td>{GENDER_LABEL[p.gender] ?? p.gender}</td>
                  <td>{p.birthDate}</td>
                  <td>{p.primaryBranch}</td>
                  <td>{p.primaryPractitioner ?? '—'}</td>
                  <td>{p.deathDate ? 'Deceased' : p.status === 'active' ? 'Active' : 'Inactive'}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <div className="pager">
            <button disabled={current <= 1} onClick={() => update({ page: '1' }, true)}>«</button>
            <button disabled={current <= 1} onClick={() => update({ page: String(current - 1) }, true)}>‹</button>
            <span>Page {current} of {pages}</span>
            <button disabled={current >= pages} onClick={() => update({ page: String(current + 1) }, true)}>›</button>
            <button disabled={current >= pages} onClick={() => update({ page: String(pages) }, true)}>»</button>
            <select value={size} onChange={(e) => update({ size: e.target.value === '100' ? null : e.target.value })}>
              {PAGE_SIZES.map((n) => <option key={n} value={n}>{n} per page</option>)}
            </select>
          </div>
        </>
      )}
    </>
  );
}
