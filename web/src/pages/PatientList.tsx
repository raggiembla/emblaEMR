import { useNavigate, useSearchParams } from 'react-router';
import { useApi } from '../api';
import { Status, Tags } from '../components';
import { date } from '../format';
import { useSession } from '../session';
import type { PatientSummary } from '../types';

export default function PatientList() {
  const [params, setParams] = useSearchParams();
  const q = params.get('q') ?? '';
  const op = params.get('op') === 'true';
  const navigate = useNavigate();
  const { can } = useSession();
  const { data, error, loading } = useApi<PatientSummary[]>(
    `/patients?q=${encodeURIComponent(q)}&op=${op}`,
  );

  const update = (next: { q?: string; op?: boolean }) => {
    const p = new URLSearchParams(params);
    if (next.q !== undefined) (next.q ? p.set('q', next.q) : p.delete('q'));
    if (next.op !== undefined) (next.op ? p.set('op', 'true') : p.delete('op'));
    setParams(p, { replace: true });
  };

  return (
    <>
      <h1>Patients</h1>
      <div className="toolbar">
        <input
          type="search"
          placeholder="Search by name or MRN…"
          value={q}
          onChange={(e) => update({ q: e.target.value })}
        />
        <label>
          <input type="checkbox" checked={op} onChange={(e) => update({ op: e.target.checked })} />
          O&amp;P patients only
        </label>
        {data && <span className="muted">{data.length} patients</span>}
        {can('patients.write') && <button className="primary" onClick={() => navigate('/patients/new')}>New patient</button>}
      </div>
      <Status error={error} loading={loading} />
      {data && (
        <table className="grid clickable">
          <thead>
            <tr>
              <th>Name</th><th>MRN</th><th>Age / Sex</th><th>City</th><th>O&amp;P</th><th>Visits</th><th>Last visit</th>
            </tr>
          </thead>
          <tbody>
            {data.map((p) => (
              <tr key={p.id} onClick={() => navigate(`/patients/${p.id}`)}>
                <td>
                  <strong>{p.lastName}, {p.firstName}</strong>
                  {p.deathDate && <span className="tag tag-deceased">Deceased</span>}
                </td>
                <td className="mono">{p.mrn}</td>
                <td>{p.age} / {p.gender}</td>
                <td>{p.city}</td>
                <td><Tags tags={p.tags} /></td>
                <td>{p.encounterCount}</td>
                <td>{date(p.lastVisit)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </>
  );
}
