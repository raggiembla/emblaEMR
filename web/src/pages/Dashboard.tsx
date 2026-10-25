import type { ReactNode } from 'react';
import { Link } from 'react-router';
import { useApi } from '../api';
import { Status } from '../components';
import { money } from '../format';
import { useSession } from '../session';
import type { Stats } from '../types';

export default function Dashboard() {
  const { session, can } = useSession();
  const { data, error, loading } = useApi<Stats>('/stats');

  /** A stat box that links only if the user may open the page behind it. */
  const Stat = ({ to, allowed, children }: { to?: string; allowed?: boolean; children: ReactNode }) =>
    to && allowed ? <Link to={to} className="stat">{children}</Link> : <div className="stat">{children}</div>;

  return (
    <>
      <h1>{session.tenant.name}</h1>
      <p className="muted intro">
        Signed in as {session.user.name} ({session.roleLabels.join(', ')}). This clinic's data is stored in the {session.tenant.regionName} region.
      </p>
      <Status error={error} loading={loading} />
      {data && (
        <div className="stats">
          <Stat to="/patients" allowed={can('patients.read')}><strong>{data.patients}</strong>Patients</Stat>
          <Stat to="/patients?op=true" allowed={can('patients.read')}><strong>{data.opPatients}</strong>O&amp;P patients</Stat>
          <Stat to="/orders" allowed={can('orders.read')}><strong>{data.openOrders}</strong>Open orders</Stat>
          <Stat><strong>{data.encounters.toLocaleString()}</strong>Encounters</Stat>
          <Stat><strong>{money(data.totalBilled)}</strong>Billed</Stat>
          <Stat><strong>{money(data.insurancePaid)}</strong>Paid by insurance</Stat>
        </div>
      )}
    </>
  );
}
