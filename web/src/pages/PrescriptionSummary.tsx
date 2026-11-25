import { useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { useApi } from '../api';
import { Card, Status, StatusPill } from '../components';
import { ORDER_FLOW, STATUS_LABEL, date, money } from '../format';
import type { OrderStatus, OrderSummary } from '../types';
import ColumnFunnel from '../ColumnFunnel';

// Nymbl mock-up: "Prescription Summary". A prescription is an emblaEMR case (order). Quick filters with dollar totals,
// filters, a sortable table and a CSV export. Nymbl's authorization cards need payer-authorization data emblaEMR
// doesn't have; the cards below are the ones our data supports, two of them about Business Central.

interface Prescription extends OrderSummary {
  patientNo: number | null;
  description: string;
  branch: string;
  statusSince: string | null;
  daysInStatus: number | null;
  lastActivity: string | null;
  createdBy: string | null;
  /** Clinic-local YYYY-MM-DDTHH:MM of the delivery appointment, if one is booked (Scheduling). */
  deliveryAt: string | null;
  total: number;
  bc: { jobNo: string | null; state: 'none' | 'pending' | 'open' | 'failed' | 'invoiced' };
}

const DAY = 24 * 3600 * 1000;
const isOpen = (p: Prescription) => p.status !== 'delivered' && p.status !== 'cancelled';
const ageDays = (iso: string | null) => (iso ? (Date.now() - Date.parse(iso)) / DAY : Infinity);
/** Now as clinic-local YYYY-MM-DDTHH:MM, to compare with appointment times. */
const localNow = () => {
  const d = new Date();
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
};

const QUICK: { key: string; label: string; test: (p: Prescription) => boolean }[] = [
  { key: 'all', label: 'All', test: () => true },
  { key: 'new', label: 'New Rx (7 days old or less)', test: (p) => ageDays(p.createdAt) <= 7 },
  { key: 'stale', label: 'No action in 7 days', test: (p) => isOpen(p) && ageDays(p.lastActivity) > 7 },
  { key: 'delivery', label: 'Delivery Scheduled', test: (p) => isOpen(p) && !!p.deliveryAt && p.deliveryAt >= localNow() },
  { key: 'overdue', label: 'Delivery Overdue', test: (p) => isOpen(p) && !!p.deliveryAt && p.deliveryAt < localNow() },
  { key: 'fabrication', label: 'In fabrication', test: (p) => p.status === 'fabrication' },
  { key: 'ready', label: 'Ready to deliver (fitting)', test: (p) => p.status === 'fitting' },
  { key: 'uninvoiced', label: 'Delivered, not yet invoiced in BC', test: (p) => p.status === 'delivered' && p.bc.jobNo !== null && p.bc.state !== 'invoiced' },
  { key: 'bc', label: 'BC needs attention', test: (p) => p.bc.state === 'failed' },
];

const DEVICE: Record<string, string> = { prosthesis: 'Prosthetic', orthosis: 'Orthotic' };
const BC_LABEL: Record<Prescription['bc']['state'], string> = {
  none: '—', pending: 'Sending…', open: 'Job open', failed: 'Needs attention', invoiced: 'Invoiced',
};

type SortKey = 'patient' | 'prescription' | 'device' | 'branch' | 'status' | 'days' | 'created' | 'createdBy' | 'total';
const COLUMNS: [SortKey, string][] = [
  ['patient', 'Patient'], ['prescription', 'Prescription'], ['device', 'Device type'], ['branch', 'Rx branch'],
  ['status', 'Status'], ['days', 'Days in Rx status'], ['created', 'Created date'], ['createdBy', 'Created by'], ['total', 'Amount'],
];

function sortValue(p: Prescription, key: SortKey): string | number {
  switch (key) {
    case 'patient': return p.patientName.toLowerCase();
    case 'prescription': return p.orderNo;
    case 'device': return p.type;
    case 'branch': return p.branch;
    case 'status': return ORDER_FLOW.indexOf(p.status as OrderStatus);
    case 'days': return p.daysInStatus ?? -1;
    case 'created': return p.createdAt;
    case 'createdBy': return p.createdBy ?? '';
    case 'total': return p.total;
  }
}

/** What a cell shows, for the column funnels. */
function cellText(p: Prescription, key: SortKey): string {
  switch (key) {
    case 'patient': return `# ${p.patientNo ?? ''} | ${p.patientName}`;
    case 'prescription': return `# ${p.orderNo} | ${p.description}`;
    case 'device': return DEVICE[p.type] ?? p.type;
    case 'branch': return p.branch;
    case 'status': return STATUS_LABEL[p.status as OrderStatus] ?? p.status;
    case 'days': return String(p.daysInStatus ?? '');
    case 'created': return date(p.createdAt);
    case 'createdBy': return p.createdBy ?? '';
    case 'total': return String(p.total);
  }
}
const FUNNEL_OPTIONS: Partial<Record<SortKey, string[]>> = {
  device: ['Prosthetic', 'Orthotic'],
  status: [...ORDER_FLOW, 'cancelled'].map((s) => STATUS_LABEL[s as OrderStatus] ?? s),
};

function exportCsv(rows: Prescription[]) {
  const cells = (p: Prescription) => [p.patientNo ?? '', p.patientName, p.orderNo, p.description, DEVICE[p.type] ?? p.type, p.branch,
    STATUS_LABEL[p.status as OrderStatus] ?? p.status, p.daysInStatus ?? '', date(p.createdAt), p.createdBy ?? '', p.practitioner ?? '',
    p.total, p.bc.jobNo ?? '', BC_LABEL[p.bc.state]];
  const header = ['Patient #', 'Patient', 'Prescription', 'Description', 'Device type', 'Rx branch', 'Status', 'Days in status',
    'Created', 'Created by', 'Practitioner', 'Amount', 'BC job', 'BC state'];
  const csv = [header, ...rows.map(cells)].map((r) => r.map((v) => `"${String(v).replace(/"/g, '""')}"`).join(',')).join('\r\n');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
  a.download = `prescription-summary-${new Date().toISOString().slice(0, 10)}.csv`;
  a.click();
  URL.revokeObjectURL(a.href);
}

export default function PrescriptionSummary() {
  const { data, error, loading } = useApi<Prescription[]>('/prescriptions');
  const [params, setParams] = useSearchParams();
  const quick = params.get('quick') ?? 'all';
  const [showQuick, setShowQuick] = useState(true);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [practitioner, setPractitioner] = useState('');
  const [device, setDevice] = useState('');
  const [sort, setSort] = useState<{ key: SortKey; desc: boolean }>({ key: 'created', desc: true });
  // Funnel filter per column heading (Nymbl): "contains" on what the cell shows, or a pick for device type and status.
  const [colFilters, setColFilters] = useState<Partial<Record<SortKey, string>>>({});

  const all = useMemo(() => data ?? [], [data]);
  const practitioners = useMemo(() => [...new Set(all.map((p) => p.practitioner).filter((x): x is string => !!x))].sort(), [all]);
  const quickTest = QUICK.find((q) => q.key === quick)?.test ?? (() => true);

  const rows = useMemo(() => {
    const q = search.trim().toLowerCase();
    return all
      .filter(quickTest)
      .filter((p) => !statusFilter || p.status === statusFilter)
      .filter((p) => !practitioner || p.practitioner === practitioner)
      .filter((p) => !device || p.type === device)
      .filter((p) => !q || [p.patientName, p.orderNo, p.description, String(p.patientNo ?? ''), p.bc.jobNo ?? '']
        .some((v) => v.toLowerCase().includes(q)))
      .filter((p) => Object.entries(colFilters).every(([k, v]) => !v || cellText(p, k as SortKey).toLowerCase().includes(v.toLowerCase())))
      .sort((a, b) => {
        const x = sortValue(a, sort.key), y = sortValue(b, sort.key);
        return (x < y ? -1 : x > y ? 1 : 0) * (sort.desc ? -1 : 1);
      });
  }, [all, quickTest, search, statusFilter, practitioner, device, sort, colFilters]);

  const activeFilters = [statusFilter, practitioner, device, search.trim(), ...Object.values(colFilters)].filter(Boolean).length;
  const clear = () => { setSearch(''); setStatusFilter(''); setPractitioner(''); setDevice(''); setColFilters({}); };
  const sortBy = (key: SortKey) => setSort((s) => ({ key, desc: s.key === key ? !s.desc : key === 'created' || key === 'total' || key === 'days' }));

  return (
    <>
      <h1>Prescription Summary</h1>
      <Status error={error} loading={loading} />
      {data && (
        <>
          <Card>
            <div className="quick-head">
              <h3>Quick filters</h3>
              <button className="link" onClick={() => setShowQuick(!showQuick)}>{showQuick ? 'Hide ▴' : 'Show ▾'}</button>
            </div>
            {showQuick && (
              <div className="quick-filters">
                {QUICK.map((q) => {
                  const match = all.filter(q.test);
                  return (
                    <button key={q.key} className={`quick-card${quick === q.key ? ' active' : ''}${q.key === 'bc' && match.length ? ' alert' : ''}`}
                      onClick={() => setParams(q.key === 'all' ? {} : { quick: q.key }, { replace: true })}>
                      <span>{q.label}</span>
                      <strong>{money(match.reduce((s, p) => s + p.total, 0))}</strong>
                      <small>{match.length} Rx</small>
                    </button>
                  );
                })}
              </div>
            )}
          </Card>

          <Card>
            <div className="rx-toolbar">
              <input type="search" placeholder="Search results" value={search} onChange={(e) => setSearch(e.target.value)} />
              <select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)} aria-label="Rx status">
                <option value="">Rx status</option>
                {[...ORDER_FLOW, 'cancelled'].map((s) => <option key={s} value={s}>{STATUS_LABEL[s as OrderStatus] ?? s}</option>)}
              </select>
              <select value={practitioner} onChange={(e) => setPractitioner(e.target.value)} aria-label="Practitioner">
                <option value="">Practitioner</option>
                {practitioners.map((x) => <option key={x}>{x}</option>)}
              </select>
              <select value={device} onChange={(e) => setDevice(e.target.value)} aria-label="Device type">
                <option value="">Device type</option>
                <option value="prosthesis">Prosthetic</option>
                <option value="orthosis">Orthotic</option>
              </select>
              <span className="muted small">{activeFilters ? `${activeFilters} filter${activeFilters > 1 ? 's' : ''}` : 'All filters off'}</span>
              <span style={{ flex: 1 }} />
              <button onClick={clear} disabled={!activeFilters}>✕ Clear filters</button>
              <button className="primary" onClick={() => exportCsv(rows)} title="Download as CSV (opens in Excel)">⤓ Excel</button>
            </div>

            <p className="muted small">Showing <b>{rows.length}</b> of <b>{all.length}</b> prescriptions · {money(rows.reduce((s, p) => s + p.total, 0))}</p>
            <div className="table-scroll">
              <table className="grid rx-summary">
                <thead>
                  <tr>
                    {COLUMNS.map(([key, label]) => (
                      <th key={key} className={`crm-th${key === 'total' || key === 'days' ? ' num' : ''}`}>
                        <span className="sortable" onClick={() => sortBy(key)}>{label}</span>
                        <ColumnFunnel label={label} value={colFilters[key] ?? ''} options={FUNNEL_OPTIONS[key]}
                          onChange={(v) => setColFilters({ ...colFilters, [key]: v })} />
                        <span className="sortable sort-arrow" onClick={() => sortBy(key)}>{sort.key === key ? (sort.desc ? '↓' : '↑') : '⇅'}</span>
                      </th>
                    ))}
                    <th>Business Central</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((p) => (
                    <tr key={p.id}>
                      <td><Link to={`/patients/${p.patientId}`}># {p.patientNo ?? '—'} | {p.patientName}</Link></td>
                      <td><Link to={`/orders/${p.id}`}># {p.orderNo} | {p.description || '—'}</Link></td>
                      <td>{DEVICE[p.type] ?? p.type}</td>
                      <td>{p.branch}</td>
                      <td><StatusPill status={p.status as OrderStatus} /></td>
                      <td className="num">{p.daysInStatus ?? '—'}</td>
                      <td>{date(p.createdAt)}</td>
                      <td className="small">{p.createdBy ?? '—'}</td>
                      <td className="num">{money(p.total)}</td>
                      <td className={`small bc-${p.bc.state}`}>
                        {p.bc.jobNo ? <span className="mono">{p.bc.jobNo}</span> : null} {BC_LABEL[p.bc.state]}
                      </td>
                    </tr>
                  ))}
                  {!rows.length && <tr><td colSpan={COLUMNS.length + 1} className="muted">No prescriptions match.</td></tr>}
                </tbody>
              </table>
            </div>
          </Card>
        </>
      )}
    </>
  );
}
