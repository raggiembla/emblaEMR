import { NavLink, Route, Routes } from 'react-router';
import Dashboard from './pages/Dashboard';
import PatientList from './pages/PatientList';
import PatientChart from './pages/PatientChart';
import NewPatient from './pages/NewPatient';
import Orders from './pages/Orders';
import OrderDetail from './pages/OrderDetail';
import Integration from './pages/Integration';
import Audit from './pages/Audit';
import Login from './pages/Login';
import { SessionProvider, useSession } from './session';
import { REGION_LABEL } from './format';

export default function App() {
  return (
    <SessionProvider signIn={(onSignIn) => <Login onSignIn={onSignIn} />}>
      <Shell />
    </SessionProvider>
  );
}

function Shell() {
  const { can } = useSession();
  return (
    <div className="shell">
      <aside className="sidebar">
        <div className="brand">
          embla<span>EMR</span>
        </div>
        <nav>
          <NavLink to="/" end>Dashboard</NavLink>
          {can('patients.read') && <NavLink to="/patients">Patients</NavLink>}
          {can('orders.read') && <NavLink to="/orders">Orders</NavLink>}
          {can('integration.read') && <NavLink to="/integration">Integration</NavLink>}
          {can('audit.read') && <NavLink to="/audit">Audit log</NavLink>}
        </nav>
        <UserPanel />
        <footer>Synthetic data (Synthea). No real patients.</footer>
      </aside>
      <main className="main">
        <Routes>
          <Route path="/" element={<Dashboard />} />
          <Route path="/patients" element={<PatientList />} />
          <Route path="/patients/new" element={<NewPatient />} />
          <Route path="/patients/:id/*" element={<PatientChart />} />
          <Route path="/orders" element={<Orders />} />
          <Route path="/orders/:id" element={<OrderDetail />} />
          <Route path="/integration" element={<Integration />} />
          <Route path="/audit" element={<Audit />} />
        </Routes>
      </main>
    </div>
  );
}

function UserPanel() {
  const { session, switchTenant, signOut } = useSession();
  const { user, tenant, roleLabels, memberships } = session;
  return (
    <div className="user-panel">
      <div className="user-name">{user.name}</div>
      <div className="small">{roleLabels.join(', ')}</div>
      {memberships.length > 1 ? (
        <select value={tenant.id} onChange={(e) => switchTenant(e.target.value)} aria-label="Clinic">
          {memberships.map((m) => (
            <option key={m.tenantId} value={m.tenantId}>{m.tenantName} ({REGION_LABEL[m.region]})</option>
          ))}
        </select>
      ) : <div className="small">{tenant.name}</div>}
      <div className="small">
        Data stored in <span className={`region region-${tenant.region}`}>{REGION_LABEL[tenant.region]}</span> {tenant.regionName}
      </div>
      <button className="link light" onClick={signOut}>Sign out</button>
    </div>
  );
}
