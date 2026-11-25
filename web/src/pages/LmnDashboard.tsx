import { useMemo, useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import { getJson, postJson, useApi } from '../api';
import { Card, Status } from '../components';
import { date } from '../format';
import { useSession } from '../session';
import type { OrderSummary, PatientSummary } from '../types';

// Nymbl mock-up: "LMN Patient Dashboard". Letter of Medical Necessity evaluations: a therapist evaluates the patient,
// the signed letter supports the prescription toward the insurer. Clinical documentation; nothing goes to BC.

interface Evaluation {
  id: number;
  patientId: string;
  patientNo: number | null;
  patientName: string;
  birthDate: string;
  orderId: string | null;
  prescription: string | null;
  therapist: string;
  practitioner: string | null;
  status: 'started' | 'scheduled' | 'completed' | 'failed' | 'signed';
  appointmentDate: string | null;
  uploaded: boolean;
  createdAt: string;
  elapsedDays: number;
}
interface Options { therapists: string[]; practitioners: string[]; statuses: Evaluation['status'][]; defaultPractitioner: string | null }

const STATUS: Record<Evaluation['status'], { label: string; icon: string }> = {
  started: { label: 'Evaluation Started', icon: '▶' },
  scheduled: { label: 'Appointment Scheduled', icon: '◷' },
  completed: { label: 'Evaluation Completed', icon: '✓' },
  failed: { label: 'Evaluation Failed', icon: '✕' },
  signed: { label: 'LMN Signed', icon: '✍' },
};
// Open evaluations older than this get a warning, like Nymbl's red "628 days".
const WARN_DAYS = 30;
const PAGE_SIZES = [10, 25, 50];

type SortKey = 'patient' | 'prescription' | 'dob' | 'created' | 'elapsed' | 'status' | 'appointment' | 'therapist' | 'uploaded' | 'practitioner';
const COLUMNS: [SortKey, string][] = [
  ['patient', 'Patient name'], ['prescription', 'Prescription'], ['dob', 'DOB'], ['created', 'Created on'], ['elapsed', 'Elapsed'],
  ['status', 'Status'], ['appointment', 'Appointment date'], ['therapist', 'Therapist'], ['uploaded', 'Evaluation uploaded'],
  ['practitioner', 'Practitioner'],
];
const value = (e: Evaluation, k: SortKey): string | number => ({
  patient: e.patientName.toLowerCase(), prescription: e.prescription ?? '', dob: e.birthDate, created: e.createdAt,
  elapsed: e.elapsedDays, status: e.status, appointment: e.appointmentDate ?? '', therapist: e.therapist,
  uploaded: e.uploaded ? 1 : 0, practitioner: e.practitioner ?? '',
})[k];

export default function LmnDashboard() {
  const { can } = useSession();
  const canWrite = can('orders.write');
  const [criteria, setCriteria] = useState({ practitioner: '', therapist: '', from: '', to: '' });
  const [showCriteria, setShowCriteria] = useState(true);
  const query = new URLSearchParams(Object.entries(criteria).filter(([, v]) => v)).toString();
  const list = useApi<Evaluation[]>(`/lmn${query ? `?${query}` : ''}`);
  const options = useApi<Options>('/lmn/options');
  const [search, setSearch] = useState('');
  const [applied, setApplied] = useState('');
  const [sort, setSort] = useState<{ key: SortKey; desc: boolean }>({ key: 'created', desc: true });
  const [size, setSize] = useState(10);
  const [page, setPage] = useState(1);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const rows = useMemo(() => {
    const q = applied.trim().toLowerCase();
    return (list.data ?? [])
      .filter((e) => !q || e.patientName.toLowerCase().includes(q) || String(e.patientNo ?? '').includes(q))
      .sort((a, b) => {
        const x = value(a, sort.key), y = value(b, sort.key);
        return (x < y ? -1 : x > y ? 1 : 0) * (sort.desc ? -1 : 1);
      });
  }, [list.data, applied, sort]);
  const pages = Math.max(1, Math.ceil(rows.length / size));
  const current = Math.min(page, pages);
  const shown = rows.slice((current - 1) * size, current * size);

  async function update(e: Evaluation, change: Partial<Pick<Evaluation, 'status' | 'uploaded' | 'appointmentDate'>>) {
    setError(null);
    try {
      const updated = await postJson<Evaluation>(`/lmn/${e.id}`, change);
      list.setData((list.data ?? []).map((x) => (x.id === e.id ? updated : x)));
    } catch (err) {
      setError((err as Error).message);
    }
  }

  return (
    <>
      <div className="toolbar">
        <h1>LMN Patient Dashboard</h1>
        <span style={{ flex: 1 }} />
        {canWrite && <button className="primary" onClick={() => setCreating(true)}>+ New Evaluation</button>}
      </div>

      {creating && options.data && (
        <NewEvaluation options={options.data} onCancel={() => setCreating(false)}
          onCreated={(e) => { list.setData([e, ...(list.data ?? [])]); setCreating(false); }} />
      )}

      <Card>
        <div className="quick-head">
          <h3>Search criteria</h3>
          <button className="link" onClick={() => setShowCriteria(!showCriteria)}>{showCriteria ? '—' : '+'}</button>
        </div>
        {showCriteria && (
          <div className="rx-toolbar">
            <label className="inline">Practitioner
              <select value={criteria.practitioner} onChange={(e) => { setCriteria({ ...criteria, practitioner: e.target.value }); setPage(1); }}>
                <option value="">All</option>
                {options.data?.practitioners.map((x) => <option key={x}>{x}</option>)}
              </select>
            </label>
            <label className="inline">Therapist
              <select value={criteria.therapist} onChange={(e) => { setCriteria({ ...criteria, therapist: e.target.value }); setPage(1); }}>
                <option value="">All</option>
                {options.data?.therapists.map((x) => <option key={x}>{x}</option>)}
              </select>
            </label>
            <label className="inline">Created date range
              <input type="date" value={criteria.from} onChange={(e) => setCriteria({ ...criteria, from: e.target.value })} aria-label="From" />
              <span className="muted">–</span>
              <input type="date" value={criteria.to} onChange={(e) => setCriteria({ ...criteria, to: e.target.value })} aria-label="To" />
            </label>
          </div>
        )}
      </Card>

      <Card>
        <form className="rx-toolbar" onSubmit={(e) => { e.preventDefault(); setApplied(search); setPage(1); }}>
          <span style={{ flex: 1 }} />
          <input type="search" placeholder="Search by patient name or #" value={search} onChange={(e) => setSearch(e.target.value)} />
          <button className="primary">⌕ Search</button>
        </form>
        <Status {...list} />
        {error && <p className="error">{error}</p>}
        {list.data && (
          <>
            <div className="table-scroll">
              <table className="grid lmn-table">
                <thead>
                  <tr>
                    {COLUMNS.map(([key, label]) => (
                      <th key={key} className="sortable" onClick={() => setSort((s) => ({ key, desc: s.key === key ? !s.desc : key === 'created' || key === 'elapsed' }))}>
                        {label}{sort.key === key ? (sort.desc ? ' ↓' : ' ↑') : ' ⇅'}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {shown.map((e) => {
                    const open = e.status !== 'signed' && e.status !== 'failed';
                    return (
                      <tr key={e.id}>
                        <td><Link to={`/patients/${e.patientId}`}># {e.patientNo ?? '—'} | {e.patientName}</Link></td>
                        <td>{e.orderId ? <Link to={`/orders/${e.orderId}`}># {e.prescription}</Link> : <span className="muted">—</span>}</td>
                        <td>{e.birthDate}</td>
                        <td>{date(e.createdAt)}</td>
                        <td className={open && e.elapsedDays > WARN_DAYS ? 'elapsed-warn' : ''}>
                          {open && e.elapsedDays > WARN_DAYS ? '⚠ ' : ''}{e.elapsedDays} days
                        </td>
                        <td>
                          {canWrite ? (
                            <select className={`lmn-status lmn-${e.status}`} value={e.status} onChange={(x) => update(e, { status: x.target.value as Evaluation['status'] })}>
                              {(options.data?.statuses ?? [e.status]).map((s) => <option key={s} value={s}>{STATUS[s].icon} {STATUS[s].label}</option>)}
                            </select>
                          ) : <span className={`lmn-status lmn-${e.status}`}>{STATUS[e.status].icon} {STATUS[e.status].label}</span>}
                        </td>
                        <td>
                          {canWrite ? (
                            <input type="date" className="lmn-date" value={e.appointmentDate ?? ''}
                              onChange={(x) => update(e, { appointmentDate: x.target.value, ...(e.status === 'started' && x.target.value ? { status: 'scheduled' } : {}) })} />
                          ) : date(e.appointmentDate)}
                        </td>
                        <td>{e.therapist}</td>
                        <td>
                          <button className={`yesno ${e.uploaded ? 'yes' : 'no'}`} disabled={!canWrite}
                            title={canWrite ? 'Click to change' : undefined} onClick={() => update(e, { uploaded: !e.uploaded })}>
                            {e.uploaded ? '✓ Yes' : '✕ No'}
                          </button>
                        </td>
                        <td>{e.practitioner ?? '—'}</td>
                      </tr>
                    );
                  })}
                  {!shown.length && <tr><td colSpan={COLUMNS.length} className="muted">No evaluations match.</td></tr>}
                </tbody>
              </table>
            </div>
            <div className="pager">
              <span className="muted small">Showing {rows.length ? (current - 1) * size + 1 : 0} to {(current - 1) * size + shown.length} of {rows.length} entries</span>
              <button disabled={current <= 1} onClick={() => setPage(1)}>«</button>
              <button disabled={current <= 1} onClick={() => setPage(current - 1)}>‹</button>
              <span>{current}</span>
              <button disabled={current >= pages} onClick={() => setPage(current + 1)}>›</button>
              <button disabled={current >= pages} onClick={() => setPage(pages)}>»</button>
              <select value={size} onChange={(e) => { setSize(Number(e.target.value)); setPage(1); }}>
                {PAGE_SIZES.map((n) => <option key={n} value={n}>{n}</option>)}
              </select>
            </div>
          </>
        )}
      </Card>
    </>
  );
}

/** New Evaluation: find the patient, optionally pick one of their prescriptions, a therapist and an appointment. */
function NewEvaluation({ options, onCancel, onCreated }: { options: Options; onCancel: () => void; onCreated: (e: Evaluation) => void }) {
  const [q, setQ] = useState('');
  const [matches, setMatches] = useState<PatientSummary[]>([]);
  const [patient, setPatient] = useState<PatientSummary | null>(null);
  const [orders, setOrders] = useState<OrderSummary[]>([]);
  const [form, setForm] = useState({ orderId: '', therapist: options.therapists[0] ?? '', practitioner: options.defaultPractitioner ?? '', appointmentDate: '' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function find(text: string) {
    setQ(text);
    setMatches(text.trim().length >= 2 ? (await getJson<PatientSummary[]>(`/patients?q=${encodeURIComponent(text)}`)).slice(0, 8) : []);
  }
  async function pick(p: PatientSummary) {
    setPatient(p);
    setMatches([]);
    setOrders(await getJson<OrderSummary[]>(`/patients/${p.id}/orders`));
  }
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!patient) return;
    setBusy(true);
    setError(null);
    try {
      onCreated(await postJson<Evaluation>('/lmn', { patientId: patient.id, ...form, orderId: form.orderId || undefined }));
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  }

  return (
    <Card title="New Evaluation">
      <form className="order-form" onSubmit={submit}>
        <div className="fields">
          <label className="wide">Patient
            {patient ? (
              <span className="picked-patient"># {patient.patientNo} | {patient.lastName}, {patient.firstName}
                <button type="button" className="link" onClick={() => { setPatient(null); setOrders([]); }}>change</button></span>
            ) : (
              <>
                <input autoFocus placeholder="Name or patient #" value={q} onChange={(e) => void find(e.target.value)} />
                {!!matches.length && (
                  <ul className="picker">
                    {matches.map((m) => <li key={m.id}><button type="button" onClick={() => void pick(m)}># {m.patientNo} | {m.lastName}, {m.firstName} · {m.birthDate}</button></li>)}
                  </ul>
                )}
              </>
            )}
          </label>
          <label className="wide">Prescription (optional)
            <select value={form.orderId} onChange={(e) => setForm({ ...form, orderId: e.target.value })} disabled={!patient}>
              <option value="">—</option>
              {orders.map((o) => <option key={o.id} value={o.id}>{o.orderNo} · {o.type}{o.side ? ` · ${o.side}` : ''}</option>)}
            </select>
          </label>
          <label>Therapist
            <input list="lmn-therapists" value={form.therapist} onChange={(e) => setForm({ ...form, therapist: e.target.value })} required maxLength={80} />
            <datalist id="lmn-therapists">{options.therapists.map((t) => <option key={t} value={t} />)}</datalist>
          </label>
          <label>Practitioner
            <input value={form.practitioner} onChange={(e) => setForm({ ...form, practitioner: e.target.value })} maxLength={80} />
          </label>
          <label>Appointment date
            <input type="date" value={form.appointmentDate} onChange={(e) => setForm({ ...form, appointmentDate: e.target.value })} />
          </label>
        </div>
        <div className="actions">
          <span className="muted small">Clinical documentation: stays in the EMR, nothing goes to Business Central.</span>
          <button type="button" onClick={onCancel} disabled={busy}>Cancel</button>
          <button className="primary" disabled={busy || !patient}>Create evaluation</button>
        </div>
        {error && <p className="error">{error}</p>}
      </form>
    </Card>
  );
}
