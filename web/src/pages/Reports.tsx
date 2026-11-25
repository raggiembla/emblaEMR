import { useMemo, useState } from 'react';
import { Link, useParams } from 'react-router';
import { useApi } from '../api';
import { Card, Status } from '../components';
import { dateTime, money } from '../format';
import { useSession } from '../session';

// Nymbl mock-up: Reports → All. The same three columns as Nymbl. Productivity and Miscellaneous reports run on the
// EMR's data (/reports/:key). Financial reports belong to Business Central in the BC option, so they link there.

type Entry =
  | { label: string; key: string; billing?: boolean }      // a working report in emblaEMR
  | { label: string; to: string }                          // an existing emblaEMR page
  | { label: string; bc: true }                            // in Business Central
  | { label: string; na: string };                         // no data for it in the mock-up

const BC_URL = 'http://localhost:4100';

const SECTIONS: { column: string; groups: { title: string; items: Entry[] }[] }[] = [
  {
    column: 'Financial Reports',
    groups: [
      { title: 'General Ledger & Financial Close', items: ['Accounts Receivable', 'Sales', 'Payments', 'Adjustments', 'HCPC Sales', 'HCPC Payments'].map((label) => ({ label, bc: true as const })) },
      { title: 'Claims', items: [{ label: 'Claims Activity', to: '/billing/claims' }, { label: 'Claim Status Change Tracking', key: 'claim-status', billing: true }] },
      { title: 'Balances', items: [{ label: 'Outstanding Balances', key: 'outstanding-balances', billing: true }, { label: 'Patients Owed Refund', bc: true }, { label: 'Claims Sent to Collections', bc: true }] },
      { title: 'Payments', items: [{ label: 'Cash Report', bc: true }, { label: 'Commission Calculation Report', bc: true }] },
    ],
  },
  {
    column: 'Productivity',
    groups: [
      { title: 'Purchasing and Inventory', items: [{ label: 'Purchasing History', key: 'purchasing-history' }, { label: 'Low Inventory Stock', key: 'low-inventory' }] },
      { title: 'Actionable', items: [
        { label: 'Fabrications Past Due Date', key: 'fabrication-past-due' },
        { label: 'Prescriptions With Expiring Pre-Auth', na: 'No pre-authorization data in the mock-up yet' },
        { label: 'Survey Text Messages for Appointment Types', na: 'No patient surveys in the mock-up' },
        { label: 'Overdue Rental', na: 'No rentals in the mock-up' },
      ] },
      { title: 'Efficiency', items: [
        { label: 'Average Days To Deliver By Device Type', key: 'avg-days-to-deliver' },
        { label: 'New Patients', key: 'new-patients' },
        { label: 'Delivered Prescriptions Not Billed', key: 'delivered-not-billed' },
        { label: 'Prescription Status Change Tracking', key: 'rx-status-changes' },
        { label: 'Practitioner Monthly Visit Counts', key: 'practitioner-visits' },
        { label: 'Patient Last Touch', key: 'patient-last-touch' },
        { label: 'Prescription Summary', to: '/prescriptions' },
      ] },
      { title: 'Scheduling', items: [
        { label: 'List of Appointments', to: '/appointments' },
        { label: 'Cancelled Appointments to Reschedule', key: 'cancelled-appointments' },
        { label: 'No Show Appointments to Reschedule', key: 'no-show-appointments' },
      ] },
    ],
  },
  {
    column: 'Miscellaneous',
    groups: [
      { title: 'Data Export', items: [{ label: 'Export Table', na: 'Every report has its own Excel export' }] },
      { title: 'Misc.', items: [
        { label: 'Patient Birthday', key: 'patient-birthday' },
        { label: 'Patients with Referral Source', key: 'referral-source' },
        { label: 'LMN Dashboard', to: '/lmn' },
        { label: 'Activity Log (CRM)', to: '/crm/activities' },
      ] },
    ],
  },
];

export function ReportsIndex() {
  const { can } = useSession();
  return (
    <>
      <h1 className="page-title">Reports <small>All</small></h1>
      <div className="crumbs">
        <span className="crumb-home">⌂ Clinic</span>
        <span className="muted">›</span><span className="muted">Reports</span>
        <span className="muted">›</span><span>All</span>
      </div>
      <div className="reports-grid">
        {SECTIONS.map((s) => (
          <section key={s.column}>
            <h2 className="reports-col">{s.column}</h2>
            {s.column === 'Financial Reports' && (
              <p className="muted small reports-note">In the Business Central option, the financial reports come from BC (and Power BI): one set of numbers for every EMR.</p>
            )}
            {s.groups.map((g) => (
              <div key={g.title} className="reports-group">
                <h3>{g.title}</h3>
                <ul>
                  {g.items.map((it) => (
                    <li key={it.label}>
                      {'key' in it ? (it.billing && !can('billing.read')
                        ? <span className="reports-na" title="Needs the billing role">{it.label}</span>
                        : <Link to={`/reports/${it.key}`}>{it.label}</Link>)
                        : 'to' in it ? <Link to={it.to}>{it.label} <span className="reports-tag page">page</span></Link>
                          : 'bc' in it ? <a href={BC_URL} target="_blank" rel="noreferrer">{it.label} <span className="reports-tag bc">Business Central</span></a>
                            : <span className="reports-na" title={it.na}>{it.label}</span>}
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </section>
        ))}
      </div>
    </>
  );
}

interface Column { key: string; label: string; type?: 'num' | 'money' | 'date' | 'datetime' }
interface Report { key: string; title: string; description: string; columns: Column[]; rows: Record<string, unknown>[]; generatedAt: string }

function cell(c: Column, v: unknown) {
  if (v === null || v === undefined || v === '') return '—';
  if (c.type === 'money') return money(Number(v));
  if (c.type === 'date') return String(v).slice(0, 10);
  if (c.type === 'datetime') return String(v).length > 16 ? dateTime(String(v)) : String(v).replace('T', ' ');
  return String(v);
}

export function ReportView() {
  const { key } = useParams();
  const report = useApi<Report>(`/reports/${key}`);
  const [sort, setSort] = useState<{ key: string; desc: boolean } | null>(null);
  const [q, setQ] = useState('');
  const r = report.data;
  const rows = useMemo(() => {
    if (!r) return [];
    const text = q.trim().toLowerCase();
    const list = r.rows.filter((row) => !text || r.columns.some((c) => String(row[c.key] ?? '').toLowerCase().includes(text)));
    if (!sort) return list;
    return [...list].sort((a, b) => {
      const x = a[sort.key] as string | number, y = b[sort.key] as string | number;
      return (x < y ? -1 : x > y ? 1 : 0) * (sort.desc ? -1 : 1);
    });
  }, [r, q, sort]);

  function exportCsv() {
    if (!r) return;
    const csv = [r.columns.map((c) => c.label), ...rows.map((row) => r.columns.map((c) => row[c.key] ?? ''))]
      .map((line) => line.map((v) => `"${String(v).replace(/"/g, '""')}"`).join(',')).join('\r\n');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
    a.download = `${r.key}-${r.generatedAt.slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
  }

  return (
    <>
      <h1 className="page-title">Reports <small>{r?.title ?? key}</small></h1>
      <div className="crumbs">
        <span className="crumb-home">⌂ Clinic</span>
        <span className="muted">›</span><Link to="/reports">Reports</Link>
        <span className="muted">›</span><span>{r?.title ?? key}</span>
      </div>
      <Status {...report} />
      {r && (
        <Card>
          <div className="rx-toolbar">
            <div>
              <h3 style={{ margin: 0 }}>{r.title}</h3>
              <p className="muted small" style={{ margin: '0.2rem 0 0' }}>{r.description} · {rows.length} rows · generated {dateTime(r.generatedAt)}</p>
            </div>
            <span style={{ flex: 1 }} />
            <input type="search" placeholder="Search results" value={q} onChange={(e) => setQ(e.target.value)} />
            <button className="primary" onClick={() => window.print()}>PDF</button>
            <button className="btn-green" onClick={exportCsv}>Excel</button>
          </div>
          <div className="table-scroll">
            <table className="grid">
              <thead>
                <tr>
                  {r.columns.map((c) => (
                    <th key={c.key} className={`sortable${c.type === 'num' || c.type === 'money' ? ' num' : ''}`}
                      onClick={() => setSort((s) => ({ key: c.key, desc: s?.key === c.key ? !s.desc : false }))}>
                      {c.label}{sort?.key === c.key ? (sort.desc ? ' ↓' : ' ↑') : ' ⇅'}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.map((row, i) => (
                  <tr key={i}>
                    {r.columns.map((c) => (
                      <td key={c.key} className={c.type === 'num' || c.type === 'money' ? 'num' : undefined}>
                        {c.key === 'patient' && row.patient_id ? <Link to={`/patients/${String(row.patient_id)}`}>{cell(c, row[c.key])}</Link> : cell(c, row[c.key])}
                      </td>
                    ))}
                  </tr>
                ))}
                {!rows.length && <tr><td colSpan={r.columns.length} className="muted">Nothing to report right now.</td></tr>}
              </tbody>
            </table>
          </div>
        </Card>
      )}
    </>
  );
}
