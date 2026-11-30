import { useState } from 'react';
import { useSearchParams } from 'react-router';
import { useApi } from '../api';
import { Card, Status } from '../components';
import { dateTime } from '../format';
import { useSession } from '../session';
import type { AuditEntry, ClinicUser } from '../types';

export default function Audit() {
  const { session } = useSession();
  // The patient screen's Audit History links here with ?patient=<MRN>.
  const [search] = useSearchParams();
  const [patient, setPatient] = useState(search.get('patient') ?? '');
  const [user, setUser] = useState('');
  const [outcome, setOutcome] = useState('');
  const params = new URLSearchParams(Object.entries({ patient, user, outcome }).filter(([, v]) => v));
  const log = useApi<AuditEntry[]>(`/audit?${params}`);
  // Answered by the control plane itself, not by the regional API.
  const users = useApi<ClinicUser[]>('/control/users');

  return (
    <>
      <h1>Audit log</h1>
      <p className="muted intro">
        Every access to patient data in {session.tenant.name}, including denied attempts. The log is append-only and is stored
        with the data, in the {session.tenant.regionName} region. Patients are shown by MRN: this role has no access to patient records.
      </p>

      <Card title="Users in this clinic">
        <Status {...users} />
        <table className="grid compact">
          <thead><tr><th>Name</th><th>Email</th><th>Role</th></tr></thead>
          <tbody>
            {users.data?.map((u) => <tr key={u.email}><td>{u.name}</td><td>{u.email}</td><td>{u.roles.join(', ')}</td></tr>)}
          </tbody>
        </table>
      </Card>

      <Card title="Access to patient data">
        <div className="toolbar">
          <input type="search" placeholder="Patient MRN…" value={patient} onChange={(e) => setPatient(e.target.value)} />
          <input type="search" placeholder="User email…" value={user} onChange={(e) => setUser(e.target.value)} />
          <select value={outcome} onChange={(e) => setOutcome(e.target.value)}>
            <option value="">All outcomes</option>
            <option value="allowed">Allowed</option>
            <option value="denied">Denied</option>
            <option value="not-found">Not found</option>
          </select>
          {log.data && <span className="muted">{log.data.length} entries (latest 300)</span>}
        </div>
        <Status {...log} />
        <table className="grid compact">
          <thead><tr><th>When</th><th>User</th><th>Action</th><th>Resource</th><th>Patient</th><th>Outcome</th><th>Request</th></tr></thead>
          <tbody>
            {log.data?.map((a) => (
              <tr key={a.id} className={a.outcome === 'denied' ? 'denied' : ''}>
                <td className="nowrap">{dateTime(a.at)}</td>
                <td>{a.userEmail}<div className="muted small">{a.roles}</div></td>
                <td>{a.action}</td>
                <td>{a.resourceType}{a.resourceId && <div className="muted small mono">{a.resourceId}</div>}</td>
                <td className="mono">{a.patientMrn ?? '—'}</td>
                <td><span className={`pill pill-audit-${a.outcome}`}>{a.outcome}</span></td>
                <td className="mono small muted" title={a.path}>{a.method} {a.status}<div>{a.requestId?.slice(0, 8)}</div></td>
              </tr>
            ))}
          </tbody>
        </table>
      </Card>
    </>
  );
}
