import { useMemo, useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import { getJson, postJson, useApi } from '../api';
import { Card, Status } from '../components';
import { useSession } from '../session';
import type { OrderSummary, PatientSummary } from '../types';

// Nymbl mock-up: Scheduling → "All Appointments" (list) and "Calendar" (week view), on the same data.
// Appointment times are the clinic's local time (YYYY-MM-DDTHH:MM). Nothing goes to Business Central.

interface Appointment {
  id: number;
  patientId: string;
  patientNo: number | null;
  patientName: string;
  provider: string;
  branch: string;
  orderId: string | null;
  rxNo: string | null;
  start: string;
  durationMin: number;
  type: string;
  status: ApptStatus;
  address: string;
  cellPhone: string | null;
  homePhone: string | null;
}
type ApptStatus = 'scheduled' | 'confirmed' | 'checked_in' | 'completed' | 'cancelled' | 'no_show';
interface Options { providers: string[]; defaultProvider: string | null; types: string[]; statuses: ApptStatus[]; branch: string }

const STATUS_LABEL: Record<ApptStatus, string> = {
  scheduled: 'Scheduled', confirmed: 'Confirmed', checked_in: 'Checked in', completed: 'Completed', cancelled: 'Cancelled', no_show: 'No-show',
};

const isoDate = (d: Date) => new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
const addDays = (iso: string, n: number) => { const d = new Date(`${iso}T12:00`); d.setDate(d.getDate() + n); return isoDate(d); };
const mondayOf = (iso: string) => { const d = new Date(`${iso}T12:00`); return addDays(iso, -((d.getDay() + 6) % 7)); };
const longDate = (iso: string) => new Date(`${iso}T12:00`).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' });
const dayLabel = (iso: string) => new Date(`${iso}T12:00`).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });
const timeOf = (start: string) => new Date(`${start}:00`).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });

export default function Appointments({ view }: { view: 'list' | 'calendar' }) {
  const { can } = useSession();
  const canBook = can('patients.write');
  const today = isoDate(new Date());
  // List: today + 6 days, like Nymbl's default range. Calendar: Monday to Sunday of the shown week.
  const [range, setRange] = useState(view === 'list' ? { from: today, to: addDays(today, 6) } : { from: mondayOf(today), to: addDays(mondayOf(today), 6) });
  const [filters, setFilters] = useState({ provider: '', status: '' });
  const [applied, setApplied] = useState(filters);
  const [booking, setBooking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const options = useApi<Options>('/appointments/options');
  const query = new URLSearchParams(Object.entries({ ...range, ...applied }).filter(([, v]) => v)).toString();
  const list = useApi<Appointment[]>(`/appointments?${query}`);

  async function update(a: Appointment, change: { status?: ApptStatus }) {
    setError(null);
    try {
      const updated = await postJson<Appointment>(`/appointments/${a.id}`, change);
      list.setData((list.data ?? []).map((x) => (x.id === a.id ? updated : x)));
    } catch (e) {
      setError((e as Error).message);
    }
  }

  const shiftWeek = (n: number) => setRange({ from: addDays(range.from, 7 * n), to: addDays(range.to, 7 * n) });

  return (
    <>
      <h1 className="page-title">{view === 'list' ? 'All Appointments' : 'Calendar'} <small>Scheduling</small></h1>
      <div className="crumbs">
        <span className="crumb-home">⌂ {options.data?.branch ?? 'Clinic'}</span>
        <span className="muted">›</span>
        <span className="muted">{view === 'list' ? 'All Appointments' : 'Calendar'}</span>
        <span style={{ flex: 1 }} />
        {view === 'calendar' && <button onClick={() => shiftWeek(-1)} aria-label="Previous week">‹</button>}
        <label className="range-pill">
          ▦ {longDate(range.from)} – {longDate(range.to)}
          {view === 'list' && (
            <>
              <input type="date" value={range.from} onChange={(e) => e.target.value && setRange({ from: e.target.value, to: range.to < e.target.value ? e.target.value : range.to })} aria-label="From" />
              <input type="date" value={range.to} onChange={(e) => e.target.value && setRange({ ...range, to: e.target.value })} aria-label="To" />
            </>
          )}
        </label>
        {view === 'calendar' && <button onClick={() => shiftWeek(1)} aria-label="Next week">›</button>}
        {view === 'calendar' && <button onClick={() => setRange({ from: mondayOf(today), to: addDays(mondayOf(today), 6) })}>This week</button>}
      </div>

      <Card>
        <form className="appt-filters" onSubmit={(e) => { e.preventDefault(); setApplied(filters); }}>
          <label>Filter by provider
            <select value={filters.provider} onChange={(e) => setFilters({ ...filters, provider: e.target.value })}>
              <option value="">All</option>
              {options.data?.providers.map((p) => <option key={p}>{p}</option>)}
            </select>
          </label>
          <label>Filter by branch
            <select disabled><option>{options.data?.branch ?? 'All'}</option></select>
          </label>
          <label>Filter by status
            <select value={filters.status} onChange={(e) => setFilters({ ...filters, status: e.target.value })}>
              <option value="">All</option>
              {options.data?.statuses.map((s) => <option key={s} value={s}>{STATUS_LABEL[s]}</option>)}
            </select>
          </label>
          <label>Matches displayed
            <input readOnly value={list.data ? `${list.data.length}` : ''} />
          </label>
          <div className="appt-search"><button>⌕ Search</button></div>
        </form>
      </Card>

      {canBook && <div className="actions"><button className="primary" onClick={() => setBooking(true)}>⊞ New appointment</button></div>}
      {booking && options.data && (
        <NewAppointment options={options.data} onCancel={() => setBooking(false)}
          onCreated={(a) => { setBooking(false); list.setData([...(list.data ?? []), a].sort((x, y) => x.start.localeCompare(y.start))); }} />
      )}
      {error && <p className="error">{error}</p>}
      <Status {...list} />
      {list.data && (view === 'list'
        ? <AppointmentTable rows={list.data} canBook={canBook} onStatus={(a, s) => update(a, { status: s })} />
        : <WeekCalendar rows={list.data} monday={range.from} />)}
      {canBook && view === 'list' && !!list.data?.length && (
        <div className="actions"><button className="primary" onClick={() => setBooking(true)}>⊞ New appointment</button></div>
      )}
    </>
  );
}

function AppointmentTable({ rows, canBook, onStatus }: { rows: Appointment[]; canBook: boolean; onStatus: (a: Appointment, s: ApptStatus) => void }) {
  return (
    <div className="table-scroll">
      <table className="grid appt-table">
        <thead>
          <tr><th>Patient</th><th>Provider</th><th>Rx #</th><th>Date &amp; time</th><th>Address</th><th>Appointment type</th>
            <th>Status</th><th>Cell phone number</th><th>Home phone number</th></tr>
        </thead>
        <tbody>
          {rows.map((a) => (
            <tr key={a.id} className={a.status === 'cancelled' || a.status === 'no_show' ? 'inactive' : undefined}>
              <td><Link to={`/patients/${a.patientId}`}># {a.patientNo ?? '—'} | {a.patientName}</Link></td>
              <td>{a.provider}</td>
              <td>{a.orderId ? <Link to={`/orders/${a.orderId}`}>{a.rxNo}</Link> : '—'}</td>
              <td className="nowrap">{a.start.slice(0, 10)} {timeOf(a.start)} <span className="muted small">· {a.durationMin} min</span></td>
              <td className="small">{a.address || '—'}</td>
              <td>{a.type}</td>
              <td>
                {canBook ? (
                  <select className={`appt-status appt-${a.status}`} value={a.status} onChange={(e) => onStatus(a, e.target.value as ApptStatus)}>
                    {(Object.keys(STATUS_LABEL) as ApptStatus[]).map((s) => <option key={s} value={s}>{STATUS_LABEL[s]}</option>)}
                  </select>
                ) : <span className={`appt-status appt-${a.status}`}>{STATUS_LABEL[a.status]}</span>}
              </td>
              <td className="nowrap">{a.cellPhone ?? '—'}</td>
              <td className="nowrap">{a.homePhone ?? '—'}</td>
            </tr>
          ))}
          {!rows.length && <tr><td colSpan={9} className="muted">No appointments in this range.</td></tr>}
        </tbody>
      </table>
    </div>
  );
}

const HOURS = Array.from({ length: 11 }, (_, i) => 8 + i); // 08:00–18:00
const HOUR_PX = 56;

function WeekCalendar({ rows, monday }: { rows: Appointment[]; monday: string }) {
  const days = Array.from({ length: 7 }, (_, i) => addDays(monday, i));
  const today = isoDate(new Date());
  return (
    <div className="week">
      <div className="week-head">
        <span />
        {days.map((d) => <span key={d} className={d === today ? 'today' : undefined}>{dayLabel(d)}</span>)}
      </div>
      <div className="week-body" style={{ height: HOURS.length * HOUR_PX }}>
        <div className="week-hours">{HOURS.map((h) => <span key={h} style={{ height: HOUR_PX }}>{h}:00</span>)}</div>
        {days.map((d) => (
          <div key={d} className={`week-day${d === today ? ' today' : ''}`}>
            {HOURS.map((h) => <div key={h} className="week-slot" style={{ height: HOUR_PX }} />)}
            {rows.filter((a) => a.start.startsWith(d)).map((a) => {
              const [hh, mm] = a.start.slice(11, 16).split(':').map(Number);
              const top = ((hh - HOURS[0]) + mm / 60) * HOUR_PX;
              return (
                <Link key={a.id} to={`/patients/${a.patientId}`} className={`week-appt appt-${a.status}`}
                  style={{ top, height: Math.max(22, (a.durationMin / 60) * HOUR_PX - 2) }}
                  title={`${timeOf(a.start)} · ${a.type} · ${a.patientName} · ${a.provider}`}>
                  <b>{timeOf(a.start)} {a.type}</b>
                  <span>{a.patientName}{a.rxNo ? ` · ${a.rxNo}` : ''}</span>
                </Link>
              );
            })}
          </div>
        ))}
      </div>
    </div>
  );
}

/** New appointment: find the patient, optionally one of their prescriptions, then provider, type, time and length. */
function NewAppointment({ options, onCancel, onCreated }: { options: Options; onCancel: () => void; onCreated: (a: Appointment) => void }) {
  const [q, setQ] = useState('');
  const [matches, setMatches] = useState<PatientSummary[]>([]);
  const [patient, setPatient] = useState<PatientSummary | null>(null);
  const [orders, setOrders] = useState<OrderSummary[]>([]);
  const tomorrow = useMemo(() => isoDate(new Date(Date.now() + 86400000)), []);
  const [form, setForm] = useState({
    orderId: '', provider: options.defaultProvider ?? options.providers[0] ?? '', type: options.types[0],
    date: tomorrow, time: '09:00', durationMin: 30,
  });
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
      onCreated(await postJson<Appointment>('/appointments', {
        patientId: patient.id, orderId: form.orderId || undefined, provider: form.provider, type: form.type,
        start: `${form.date}T${form.time}`, durationMin: Number(form.durationMin),
      }));
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  }

  return (
    <Card title="New appointment">
      <form className="order-form" onSubmit={submit}>
        <div className="fields">
          <label className="wide">Patient
            {patient ? (
              <span className="picked-patient"># {patient.patientNo} | {patient.lastName}, {patient.firstName}
                <button type="button" className="link" onClick={() => { setPatient(null); setOrders([]); }}>change</button></span>
            ) : (
              <>
                <input autoFocus placeholder="Name, patient # or phone" value={q} onChange={(e) => void find(e.target.value)} />
                {!!matches.length && (
                  <ul className="picker">
                    {matches.map((m) => <li key={m.id}><button type="button" onClick={() => void pick(m)}># {m.patientNo} | {m.lastName}, {m.firstName} · {m.birthDate}</button></li>)}
                  </ul>
                )}
              </>
            )}
          </label>
          <label className="wide">Prescription (Rx #, optional)
            <select value={form.orderId} onChange={(e) => setForm({ ...form, orderId: e.target.value })} disabled={!patient}>
              <option value="">—</option>
              {orders.map((o) => <option key={o.id} value={o.id}>{o.orderNo} · {o.type}{o.side ? ` · ${o.side}` : ''} · {o.status}</option>)}
            </select>
          </label>
          <label>Provider
            <input list="appt-providers" value={form.provider} onChange={(e) => setForm({ ...form, provider: e.target.value })} required maxLength={80} />
            <datalist id="appt-providers">{options.providers.map((p) => <option key={p} value={p} />)}</datalist>
          </label>
          <label>Appointment type
            <select value={form.type} onChange={(e) => setForm({ ...form, type: e.target.value })}>
              {options.types.map((t) => <option key={t}>{t}</option>)}
            </select>
          </label>
          <label>Date
            <input type="date" value={form.date} onChange={(e) => setForm({ ...form, date: e.target.value })} required />
          </label>
          <label>Time
            <input type="time" value={form.time} step={900} onChange={(e) => setForm({ ...form, time: e.target.value })} required />
          </label>
          <label>Length
            <select value={form.durationMin} onChange={(e) => setForm({ ...form, durationMin: Number(e.target.value) })}>
              {[15, 30, 45, 60, 90, 120].map((m) => <option key={m} value={m}>{m} min</option>)}
            </select>
          </label>
        </div>
        <div className="actions">
          <span className="muted small">Booked in {options.branch}. A provider can't be double-booked.</span>
          <button type="button" onClick={onCancel} disabled={busy}>Cancel</button>
          <button className="primary" disabled={busy || !patient}>Book appointment</button>
        </div>
        {error && <p className="error">{error}</p>}
      </form>
    </Card>
  );
}
