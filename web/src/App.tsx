import { useEffect, useState, type ReactNode } from 'react';
import { GuideContext, SidebarContext, useSidebar } from './sidebar';
import { useDoneSteps, watchGuideDone } from './guideDone';
import { NavLink, Route, Routes, useLocation } from 'react-router';
import PrescriptionSummary from './pages/PrescriptionSummary';
import LmnDashboard from './pages/LmnDashboard';
import Appointments from './pages/Appointments';
import TopBar from './TopBar';
import GuideHint from './GuideHint';
import LiveChange from './LiveChange';
import Claims from './pages/Claims';
import NewPurchaseOrder from './pages/purchasing/NewPurchaseOrder';
import ActivityLog from './pages/ActivityLog';
import { ReportView, ReportsIndex } from './pages/Reports';
import Maintenance from './pages/Maintenance';
import HcpcsTree from './pages/HcpcsTree';
import { FormBank, FormEditor, QuestionBank } from './pages/Questionnaire';
import { BC_URL } from './bc';
import { PurchaseOrderList, PurchaseOrderView, Vendors } from './pages/purchasing/PurchaseOrders';
import { ClinicOrderHistory, NewOrderPickPrescription } from './pages/purchasing/ClinicPurchasing';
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
    <>
      <LiveChange />
      <SessionProvider signIn={(onSignIn) => <Login onSignIn={onSignIn} />}>
        <Shell />
      </SessionProvider>
    </>
  );
}

// The sidebar can be folded to an icon rail (more room for wide pages such as Purchasing). Remembered per browser.
const SIDEBAR_KEY = 'emblaemr.sidebarCollapsed';
const GUIDE_KEY = 'emblaemr.guide';

function Shell() {
  const { can } = useSession();
  const [collapsed, setCollapsedState] = useState(() => { try { return localStorage.getItem(SIDEBAR_KEY) === '1'; } catch { return false; } });
  const setCollapsed = (v: boolean) => { setCollapsedState(v); try { localStorage.setItem(SIDEBAR_KEY, v ? '1' : '0'); } catch { /* private mode */ } };
  const [guide, setGuideState] = useState(() => { try { return localStorage.getItem(GUIDE_KEY) === '1'; } catch { return false; } });
  const setGuide = (v: boolean) => { setGuideState(v); try { localStorage.setItem(GUIDE_KEY, v ? '1' : '0'); } catch { /* private mode */ } };
  useEffect(() => { document.body.classList.toggle('guide-on', guide); }, [guide]);
  // Demo on: a number turns grey once its button was used (guideDone.ts).
  useEffect(() => (guide ? watchGuideDone() : undefined), [guide]);
  return (
    <GuideContext.Provider value={{ guide, setGuide }}>
    <SidebarContext.Provider value={{ collapsed, setCollapsed }}>
    <div className={`shell${collapsed ? ' collapsed' : ''}`}>
      <aside className="sidebar">
        <div className="brand">
          embla<span>EMR</span>
        </div>
        {/* Menu laid out like Nymbl's (mock-up): groups that open and close, the Patients group first. */}
        <nav className="nav-groups">
          <NavGroup icon={ICON.patients} label="Patients" paths={['/patients', '/prescriptions', '/lmn']} defaultOpen>
            {can('patients.read') && <NavLink to="/patients" end>All Patients</NavLink>}
            {can('patients.write') && <NavLink to="/patients/new">New Patient</NavLink>}
            {can('orders.read') && <NavLink to="/prescriptions">Prescription Summary</NavLink>}
            {can('orders.read') && <NavLink to="/lmn" title="Letters of Medical Necessity">LMN Dashboard</NavLink>}
          </NavGroup>
          <NavGroup icon={ICON.scheduling} label="Scheduling" paths={['/appointments']}>
            {can('patients.read') && <NavLink to="/appointments" end>Appointments</NavLink>}
            {can('patients.read') && <NavLink to="/appointments/calendar">Calendar</NavLink>}
          </NavGroup>
          {can('billing.read') && (
            <NavGroup icon={ICON.billing} label="Billing" paths={['/billing']}>
              <NavLink to="/billing/claims">Claims</NavLink>
              <span className="nav-soon" title="Not in the mock-up yet: payments are posted in Business Central">Payments</span>
              <span className="nav-soon" title="Not in the mock-up yet">Patient Statements</span>
              <span className="nav-soon" title="Not in the mock-up yet">Outstanding Balances</span>
            </NavGroup>
          )}
          {can('patients.read') && (
            <NavGroup icon={ICON.questionnaire} label="Questionnaire" paths={['/questionnaire']}>
              <NavLink to="/questionnaire/forms">Form Bank</NavLink>
              <NavLink to="/questionnaire/questions">Question Bank</NavLink>
            </NavGroup>
          )}
          {can('orders.read') && (
            <NavGroup icon={ICON.purchasing} label="Purchasing" paths={['/purchasing']} guide="11a">
              {/* Business Central's Clinic Purchasing (the BC option). */}
              <NavLink to="/purchasing/clinic" data-guide="11a" title="Every purchase line in the clinic, from Business Central">Clinic Order History <sup className="nav-bc">BC</sup></NavLink>
              {can('orders.write') && <NavLink to="/purchasing/order" title="Pick a prescription, then order in Business Central">New Order <sup className="nav-bc">BC</sup></NavLink>}
              <span className="nav-soon" title="Not in the mock-up yet">Shop Retail Suppliers</span>
              {/* The EMR's own purchase orders (UC-05): the Nymbl option, kept to show both side by side. */}
              <NavSub label="EMR purchase orders (Nymbl option)" paths={['/purchasing/orders', '/purchasing/new', '/purchasing/vendors']}>
                <NavLink to="/purchasing/orders">All Purchase Orders</NavLink>
                {can('orders.write') && <NavLink to="/purchasing/new">New Purchase Order</NavLink>}
                <NavLink to="/purchasing/vendors">Vendors</NavLink>
              </NavSub>
            </NavGroup>
          )}
          {can('patients.read') && (
            <NavGroup icon={ICON.crm} label="CRM" paths={['/crm']}>
              <NavLink to="/crm/activities">Activities</NavLink>
              {can('patients.write') && <NavLink to="/crm/add">Add Activity</NavLink>}
            </NavGroup>
          )}
          {/* Reporting like Nymbl's current menu: the reports themselves, in sub-groups that open and close. */}
          <NavGroup icon={ICON.reporting} label="Reporting" paths={['/', '/reports']}>
            <NavLink to="/" end>Dashboard</NavLink>
            {can('orders.read') && (
              <>
                <NavLink to="/reports" end>All Reports</NavLink>
                <NavSub label="Financials" paths={['/reports/outstanding-balances', '/reports/claim-status']}>
                  <a href={BC_URL} target="_blank" rel="noreferrer" title="In the BC option, the ledger is Business Central's">General Ledger <span className="nav-bc">BC</span></a>
                  <a href={BC_URL} target="_blank" rel="noreferrer" title="Payments are posted in Business Central">Payments <span className="nav-bc">BC</span></a>
                  {can('billing.read') && <NavLink to="/reports/outstanding-balances">Balances</NavLink>}
                </NavSub>
                <NavSub label="Scheduling" paths={['/reports/practitioner-visits', '/reports/cancelled-appointments', '/reports/no-show-appointments']}>
                  <NavLink to="/reports/practitioner-visits">Practitioner Appointments</NavLink>
                  <NavLink to="/reports/cancelled-appointments">Cancelled to Reschedule</NavLink>
                  <NavLink to="/reports/no-show-appointments">No Shows to Reschedule</NavLink>
                </NavSub>
                <NavSub label="Purchasing & Inventory" paths={['/reports/purchasing-history', '/reports/low-inventory']}>
                  <NavLink to="/reports/purchasing-history">Purchasing History</NavLink>
                  <NavLink to="/reports/low-inventory">Low Inventory Stock</NavLink>
                </NavSub>
                <NavSub label="Efficiency" paths={['/reports/new-patients', '/reports/delivered-not-billed', '/reports/rx-status-changes',
                  '/reports/claim-status', '/reports/patient-last-touch', '/reports/avg-days-to-deliver', '/reports/fabrication-past-due']}>
                  <NavLink to="/reports/new-patients">New Patients</NavLink>
                  <NavLink to="/reports/avg-days-to-deliver">Prescription Timelines</NavLink>
                  <NavLink to="/reports/delivered-not-billed">Delivered Prescription Not Billed</NavLink>
                  <NavLink to="/reports/rx-status-changes">Prescription Status Change Tracking</NavLink>
                  {can('billing.read') && <NavLink to="/reports/claim-status">Claim Status Change Tracking</NavLink>}
                  <NavLink to="/reports/fabrication-past-due">Fabrications Past Due</NavLink>
                  <NavLink to="/reports/patient-last-touch">Patient Last Touch</NavLink>
                </NavSub>
              </>
            )}
          </NavGroup>
          <NavGroup icon={ICON.productivity} label="Productivity" paths={['/orders']}>
            {can('orders.read') && <NavLink to="/orders">Orders work list</NavLink>}
          </NavGroup>
          <NavGroup icon={ICON.maintenance} label="Maintenance" paths={['/integration', '/audit', '/maintenance']}>
            {can('billing.read') && (
              <>
                <span className="nav-sub">Billing</span>
                <NavLink to="/maintenance/ar-adjustments">AR Adjustments</NavLink>
                <NavLink to="/maintenance/claim-statuses">Claim Statuses</NavLink>
                <NavLink to="/maintenance/era-reason-codes">ERA Reason Codes</NavLink>
                <NavLink to="/maintenance/device-types">Device Types</NavLink>
                <NavLink to="/maintenance/hcpcs-tree">HCPCS Tree</NavLink>
                <span className="nav-soon" title="In the BC option, G/L accounts and periods are Business Central's">GL Accounts (BC)</span>
                <span className="nav-sub">System</span>
              </>
            )}
            {can('integration.read') && <NavLink to="/integration">Integration (BC)</NavLink>}
            {can('audit.read') && <NavLink to="/audit">Audit log</NavLink>}
          </NavGroup>
        </nav>
        <UserPanel />
        <footer>Synthetic data (Synthea). No real patients.</footer>
      </aside>
      <main className="main">
        <TopBar />
        {guide && <GuideHint />}
        {/* The page scrolls sideways inside here when it is wider than the window; the top bar never moves. */}
        <div className="page">
        <Routes>
          <Route path="/" element={<Dashboard />} />
          <Route path="/patients" element={<PatientList />} />
          <Route path="/patients/new" element={<NewPatient />} />
          <Route path="/patients/:id/*" element={<PatientChart />} />
          <Route path="/prescriptions" element={<PrescriptionSummary />} />
          <Route path="/lmn" element={<LmnDashboard />} />
          <Route path="/appointments" element={<Appointments key="list" view="list" />} />
          <Route path="/appointments/calendar" element={<Appointments key="calendar" view="calendar" />} />
          <Route path="/billing/claims" element={<Claims />} />
          <Route path="/purchasing/clinic" element={<ClinicOrderHistory />} />
          <Route path="/purchasing/order" element={<NewOrderPickPrescription />} />
          <Route path="/purchasing/orders" element={<PurchaseOrderList />} />
          <Route path="/purchasing/orders/:id" element={<PurchaseOrderView />} />
          <Route path="/purchasing/new" element={<NewPurchaseOrder />} />
          <Route path="/purchasing/vendors" element={<Vendors />} />
          <Route path="/maintenance/hcpcs-tree" element={<HcpcsTree />} />
          <Route path="/maintenance/:list" element={<Maintenance />} />
          <Route path="/questionnaire/forms" element={<FormBank />} />
          <Route path="/questionnaire/forms/:id" element={<FormEditor />} />
          <Route path="/questionnaire/questions" element={<QuestionBank />} />
          <Route path="/reports" element={<ReportsIndex />} />
          <Route path="/reports/:key" element={<ReportView />} />
          <Route path="/crm/activities" element={<ActivityLog key="list" />} />
          <Route path="/crm/add" element={<ActivityLog key="add" adding />} />
          <Route path="/orders" element={<Orders />} />
          <Route path="/orders/:id" element={<OrderDetail />} />
          <Route path="/integration" element={<Integration />} />
          <Route path="/audit" element={<Audit />} />
        </Routes>
        </div>
      </main>
    </div>
    </SidebarContext.Provider>
    </GuideContext.Provider>
  );
}

const svg = (d: string) => (
  <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d={d} />
  </svg>
);
const ICON = {
  patients: svg('M16 19v-1a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v1M9 10a3 3 0 1 0 0-6 3 3 0 0 0 0 6M22 19v-1a4 4 0 0 0-3-3.9M16 4.1a3 3 0 0 1 0 5.8'),
  crm: svg('M4 7h16v12H4zM9 7V5h6v2M4 12h16'),
  questionnaire: svg('M6 3h9l4 4v14H6zM14 3v5h5M9 12h7M9 16h7'),
  scheduling: svg('M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18M12 7v5l3 2'),
  billing: svg('M3 6h18v12H3zM3 10h18M7 15h3'),
  purchasing: svg('M3 4h2l2.4 11h11.2L21 8H6.2M9 20a1 1 0 1 0 0-2 1 1 0 0 0 0 2M18 20a1 1 0 1 0 0-2 1 1 0 0 0 0 2'),
  reporting: svg('M4 20V4M4 20h16M8 16v-4M12 16V8M16 16v-6'),
  productivity: svg('M4 4h16v16H4zM8 12l3 3 5-6'),
  maintenance: svg('M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-2.9 1.2V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-2.9-1.2l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1A1.7 1.7 0 0 0 3 15H3a2 2 0 1 1 0-4h.1A1.7 1.7 0 0 0 4.6 8.9l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1A1.7 1.7 0 0 0 10 4.6V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 2.9 1.2l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1A1.7 1.7 0 0 0 21 11h.1a2 2 0 1 1 0 4z'),
};

/** A menu group like Nymbl's: label, icon and chevron; opens by itself when one of its pages is shown. */
function NavGroup({ icon, label, paths, defaultOpen = false, guide, children }: {
  icon: ReactNode; label: string; paths: string[]; defaultOpen?: boolean; children: ReactNode;
  /** Demo step of a link inside: shown on the closed group's head, so the step is visible before opening it. */
  guide?: string;
}) {
  const { pathname } = useLocation();
  const here = paths.some((p) => (p === '/' ? pathname === '/' : pathname.startsWith(p)));
  const [open, setOpen] = useState(defaultOpen || here);
  const { collapsed, setCollapsed } = useSidebar();
  // The group head carries a demo step only when that step is next (e.g. 11a once 10 is done), so it doesn't glow
  // from the start of the demo.
  const done = useDoneSteps();
  const stepReady = guide && done.has(String(Number.parseInt(guide, 10) - 1));
  // On the icon rail, an icon opens the sidebar on its group.
  const click = () => { if (collapsed) { setCollapsed(false); setOpen(true); } else setOpen(!open); };
  return (
    <div className={`nav-group${open ? ' open' : ''}${here ? ' here' : ''}`}>
      <button className="nav-group-head" onClick={click} aria-expanded={open} title={collapsed ? label : undefined}
        {...(guide && stepReady && (!open || collapsed) ? { 'data-guide': guide, 'data-guide-nodone': '' } : {})}>
        <span>{label}</span>
        <span className="nav-chevron">{open ? '▾' : '▸'}</span>
        <span className="nav-icon">{icon}</span>
      </button>
      {open && <div className="nav-group-items">{children}</div>}
    </div>
  );
}

/** A sub-group inside a menu group (Nymbl's Reporting → Financials, Scheduling, ...). Opens on its own pages. */
function NavSub({ label, paths, children }: { label: string; paths: string[]; children: ReactNode }) {
  const { pathname } = useLocation();
  const [open, setOpen] = useState(paths.includes(pathname));
  return (
    <div className={`nav-subgroup${open ? ' open' : ''}`}>
      <button className="nav-subgroup-head" onClick={() => setOpen(!open)} aria-expanded={open}>
        <span>{label}</span><span className="nav-chevron">{open ? '▾' : '▸'}</span>
      </button>
      {open && <div className="nav-subgroup-items">{children}</div>}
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
