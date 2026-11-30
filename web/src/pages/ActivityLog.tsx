import { useMemo, useState, type FormEvent } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { deleteJson, getJson, postJson, useApi } from '../api';
import { Card, Status } from '../components';
import { useSession } from '../session';
import type { PatientSummary } from '../types';

// Nymbl mock-up: CRM → Activity Log (Activities, Add Activity). Calls, emails and visits with referral sources, with
// follow-up dates. Nothing goes to Business Central.

interface Activity {
  id: number; type: string; activityDate: string; followUpDate: string | null; facility: string | null; physician: string | null;
  therapist: string | null; user: string | null; patientId: string | null; patientName: string | null; patientNo: number | null; note: string | null;
}
interface Options { types: string[]; facilities: string[]; physicians: string[]; therapists: string[]; users: string[]; me: string }

type Col = 'id' | 'type' | 'activityDate' | 'followUpDate' | 'facility' | 'physician' | 'therapist' | 'user' | 'patient' | 'note';
const COLS: [Col, string][] = [
  ['id', 'Id'], ['type', 'Activity type'], ['activityDate', 'Activity date'], ['followUpDate', 'Follow up date'], ['facility', 'Facility'],
  ['physician', 'Physician'], ['therapist', 'Therapist'], ['user', 'User'], ['patient', 'Patient name'], ['note', 'Note'],
];
const value = (a: Activity, c: Col): string | number => (c === 'patient' ? a.patientName ?? '' : (a[c as keyof Activity] as string | number | null) ?? '');
const pretty = (iso: string | null) => (iso ? new Date(`${iso}T12:00`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : '');
const todayIso = () => { const d = new Date(); return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10); };

function exportCsv(rows: Activity[], cols: Col[]) {
  const label = Object.fromEntries(COLS);
  const csv = [cols.map((c) => label[c]), ...rows.map((a) => cols.map((c) => value(a, c)))]
    .map((r) => r.map((v) => `"${String(v).replace(/"/g, '""')}"`).join(',')).join('\r\n');
  const el = document.createElement('a');
  el.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
  el.download = `activity-log-${todayIso()}.csv`;
  el.click();
  URL.revokeObjectURL(el.href);
}

export default function ActivityLog({ adding = false }: { adding?: boolean }) {
  const { can } = useSession();
  const navigate = useNavigate();
  const canEdit = can('patients.write');
  const list = useApi<Activity[]>('/crm/activities');
  const options = useApi<Options>('/crm/options');
  const [params] = useSearchParams();
  const [shown, setShown] = useState<Col[]>(COLS.map(([c]) => c));
  const [pickCols, setPickCols] = useState(false);
  const [moreFilters, setMoreFilters] = useState(false);
  const [f, setF] = useState({ type: '', user: '', from: '', to: '', due: params.get('due') === '1' });
  const [search, setSearch] = useState('');
  const [sort, setSort] = useState<{ col: Col; desc: boolean }>({ col: 'id', desc: true });
  const [size, setSize] = useState(10);
  const [page, setPage] = useState(1);
  const [editing, setEditing] = useState<Activity | 'new' | null>(adding ? 'new' : null);
  // Nymbl-style filter funnel on each column heading: "contains" text per column.
  const [colFilters, setColFilters] = useState<Partial<Record<Col, string>>>({});
  const [openFunnel, setOpenFunnel] = useState<Col | null>(null);
  const [report, setReport] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const rows = useMemo(() => {
    const q = search.trim().toLowerCase();
    const today = todayIso();
    return (list.data ?? [])
      .filter((a) => !f.type || a.type === f.type)
      .filter((a) => !f.user || a.user === f.user)
      .filter((a) => !f.from || a.activityDate >= f.from)
      .filter((a) => !f.to || a.activityDate <= f.to)
      .filter((a) => !f.due || (a.followUpDate !== null && a.followUpDate <= today))
      .filter((a) => !q || COLS.some(([c]) => String(value(a, c)).toLowerCase().includes(q)))
      .filter((a) => Object.entries(colFilters).every(([c, v]) => !v
        || (c.endsWith('Date') ? pretty(String(value(a, c as Col))).toLowerCase() : String(value(a, c as Col)).toLowerCase()).includes(v.toLowerCase())))
      .sort((a, b) => { const x = value(a, sort.col), y = value(b, sort.col); return (x < y ? -1 : x > y ? 1 : 0) * (sort.desc ? -1 : 1); });
  }, [list.data, f, search, sort, colFilters]);
  const pages = Math.max(1, Math.ceil(rows.length / size));
  const current = Math.min(page, pages);
  const visible = rows.slice((current - 1) * size, current * size);

  async function remove(a: Activity) {
    if (!confirm(`Delete activity ${a.id} (${a.type}, ${pretty(a.activityDate)})?`)) return;
    setError(null);
    try { await deleteJson(`/crm/activities/${a.id}`); list.setData((list.data ?? []).filter((x) => x.id !== a.id)); }
    catch (e) { setError((e as Error).message); }
  }
  function saved(a: Activity) {
    const exists = (list.data ?? []).some((x) => x.id === a.id);
    list.setData(exists ? (list.data ?? []).map((x) => (x.id === a.id ? a : x)) : [a, ...(list.data ?? [])]);
    setEditing(null);
    if (adding) navigate('/crm/activities');
  }

  const today = todayIso();
  const counts = (key: (a: Activity) => string | null) => Object.entries((list.data ?? []).reduce<Record<string, number>>((m, a) => {
    const k = key(a) ?? '—'; m[k] = (m[k] ?? 0) + 1; return m;
  }, {})).sort((x, y) => y[1] - x[1]);

  return (
    <>
      <div className="toolbar">
        <h1>Activity Log</h1>
        <span style={{ flex: 1 }} />
        {canEdit && <button className="primary" onClick={() => setEditing('new')}>+ Add New Activity</button>}
      </div>

      {editing && options.data && (
        <ActivityForm key={editing === 'new' ? 'new' : editing.id} options={options.data} activity={editing === 'new' ? null : editing}
          onCancel={() => { setEditing(null); if (adding) navigate('/crm/activities'); }} onSaved={saved} />
      )}

      <Card>
        <div className="quick-head">
          <h3>More filters</h3>
          <button className="link" onClick={() => setMoreFilters(!moreFilters)} aria-label="Show filters">{moreFilters ? '—' : '+'}</button>
        </div>
        {moreFilters && (
          <div className="rx-toolbar">
            <label className="inline">Activity type
              <select value={f.type} onChange={(e) => { setF({ ...f, type: e.target.value }); setPage(1); }}>
                <option value="">All</option>{options.data?.types.map((t) => <option key={t}>{t}</option>)}
              </select>
            </label>
            <label className="inline">User
              <select value={f.user} onChange={(e) => { setF({ ...f, user: e.target.value }); setPage(1); }}>
                <option value="">All</option>{options.data?.users.map((u) => <option key={u}>{u}</option>)}
              </select>
            </label>
            <label className="inline">Activity date
              <input type="date" value={f.from} onChange={(e) => setF({ ...f, from: e.target.value })} aria-label="From" />
              <span className="muted">–</span>
              <input type="date" value={f.to} onChange={(e) => setF({ ...f, to: e.target.value })} aria-label="To" />
            </label>
            <label className="inline"><input type="checkbox" checked={f.due} onChange={(e) => setF({ ...f, due: e.target.checked })} /> Follow-up due</label>
          </div>
        )}
      </Card>

      <Card>
        <div className="rx-toolbar">
          <div className="col-picker">
            <button type="button" onClick={() => setPickCols(!pickCols)}>{shown.length} columns selected ▾</button>
            {pickCols && (
              <div className="col-picker-menu">
                {COLS.map(([c, label]) => (
                  <label key={c}><input type="checkbox" checked={shown.includes(c)}
                    onChange={(e) => setShown(e.target.checked ? COLS.map(([x]) => x).filter((x) => x === c || shown.includes(x)) : shown.filter((x) => x !== c))} /> {label}</label>
                ))}
              </div>
            )}
          </div>
          <span style={{ flex: 1 }} />
          <button className="btn-green" onClick={() => setReport(!report)}>✓ Generate Report</button>
          <input type="search" placeholder="Search results" value={search} onChange={(e) => { setSearch(e.target.value); setPage(1); }} />
          <button className="primary" title="Print / save as PDF" onClick={() => window.print()}>PDF</button>
          <button className="btn-green" title="Download for Excel" onClick={() => exportCsv(rows, shown)}>Excel</button>
        </div>

        {report && list.data && (
          <div className="crm-report">
            <div><h4>By activity type</h4>{counts((a) => a.type).map(([k, n]) => <div key={k}>{k}<b>{n}</b></div>)}</div>
            <div><h4>By user</h4>{counts((a) => a.user).map(([k, n]) => <div key={k}>{k}<b>{n}</b></div>)}</div>
            <div><h4>By facility</h4>{counts((a) => a.facility).slice(0, 6).map(([k, n]) => <div key={k}>{k}<b>{n}</b></div>)}</div>
            <div><h4>Follow-ups</h4>
              <div>Due or overdue<b className="crm-due">{(list.data ?? []).filter((a) => a.followUpDate && a.followUpDate <= today).length}</b></div>
              <div>Coming up<b>{(list.data ?? []).filter((a) => a.followUpDate && a.followUpDate > today).length}</b></div>
              <div>Total activities<b>{list.data.length}</b></div>
            </div>
          </div>
        )}
        {error && <p className="error">{error}</p>}
        <Status {...list} />
        {list.data && (
          <>
            <div className="table-scroll">
              <table className="grid crm-table">
                <thead>
                  <tr>
                    {COLS.filter(([c]) => shown.includes(c)).map(([c, label]) => (
                      <th key={c} className="crm-th">
                        <span className="sortable" onClick={() => setSort((s) => ({ col: c, desc: s.col === c ? !s.desc : c === 'id' || c.endsWith('Date') }))}>
                          {label}
                        </span>
                        {c !== 'id' && c !== 'note' && (
                          <button type="button" className={`funnel${colFilters[c] ? ' on' : ''}`} title={`Filter ${label}`} aria-label={`Filter ${label}`}
                            onClick={() => setOpenFunnel(openFunnel === c ? null : c)}>
                            <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2"><path d="M3 4h18l-7 8v6l-4 2v-8z" /></svg>
                          </button>
                        )}
                        <span className="sortable sort-arrow" onClick={() => setSort((s) => ({ col: c, desc: s.col === c ? !s.desc : c === 'id' || c.endsWith('Date') }))}>
                          {sort.col === c ? (sort.desc ? '↓' : '↑') : '⇅'}
                        </span>
                        {openFunnel === c && (
                          <div className="funnel-pop">
                            {c === 'type' ? (
                              <select autoFocus value={colFilters[c] ?? ''} onChange={(e) => { setColFilters({ ...colFilters, [c]: e.target.value }); setPage(1); }}>
                                <option value="">All</option>{options.data?.types.map((t) => <option key={t}>{t}</option>)}
                              </select>
                            ) : (
                              <input autoFocus placeholder="Contains…" value={colFilters[c] ?? ''}
                                onChange={(e) => { setColFilters({ ...colFilters, [c]: e.target.value }); setPage(1); }}
                                onKeyDown={(e) => { if (e.key === 'Enter' || e.key === 'Escape') setOpenFunnel(null); }} />
                            )}
                            <span className="funnel-actions">
                              <button type="button" className="link" onClick={() => { setColFilters({ ...colFilters, [c]: '' }); setOpenFunnel(null); }}>Clear</button>
                              <button type="button" className="link" onClick={() => setOpenFunnel(null)}>Done</button>
                            </span>
                          </div>
                        )}
                      </th>
                    ))}
                    {canEdit && <th className="crm-actions">Actions</th>}
                  </tr>
                </thead>
                <tbody>
                  {visible.map((a) => (
                    <tr key={a.id}>
                      {shown.includes('id') && <td>{a.id}</td>}
                      {shown.includes('type') && <td>{a.type}</td>}
                      {shown.includes('activityDate') && <td className="nowrap">{pretty(a.activityDate)}</td>}
                      {shown.includes('followUpDate') && (
                        <td className={`nowrap${a.followUpDate && a.followUpDate <= today ? ' crm-due' : ''}`}>{pretty(a.followUpDate)}</td>
                      )}
                      {shown.includes('facility') && <td>{a.facility ?? ''}</td>}
                      {shown.includes('physician') && <td className="crm-upper">{a.physician ?? ''}</td>}
                      {shown.includes('therapist') && <td>{a.therapist ?? ''}</td>}
                      {shown.includes('user') && <td>{a.user ?? ''}</td>}
                      {shown.includes('patient') && <td>{a.patientId ? <Link to={`/patients/${a.patientId}`}>{a.patientName}</Link> : ''}</td>}
                      {shown.includes('note') && <td className="crm-note">{a.note ?? ''}</td>}
                      {canEdit && (
                        <td className="nowrap crm-actions">
                          <button className="icon-btn edit" title="Edit" onClick={() => setEditing(a)} aria-label={`Edit activity ${a.id}`}>✎</button>{' '}
                          <button className="icon-btn delete" title="Delete" onClick={() => void remove(a)} aria-label={`Delete activity ${a.id}`}>✕</button>
                        </td>
                      )}
                    </tr>
                  ))}
                  {!visible.length && <tr><td colSpan={shown.length + 1} className="muted">No activities match.</td></tr>}
                </tbody>
              </table>
            </div>
            <div className="pager">
              <span className="muted small">Showing {rows.length ? (current - 1) * size + 1 : 0} to {(current - 1) * size + visible.length} of {rows.length} entries</span>
              <button disabled={current <= 1} onClick={() => setPage(1)}>«</button>
              <button disabled={current <= 1} onClick={() => setPage(current - 1)}>‹</button>
              {Array.from({ length: pages }, (_, i) => i + 1).slice(Math.max(0, current - 3), current + 2).map((n) => (
                <button key={n} className={n === current ? 'primary' : undefined} onClick={() => setPage(n)}>{n}</button>
              ))}
              <button disabled={current >= pages} onClick={() => setPage(current + 1)}>›</button>
              <button disabled={current >= pages} onClick={() => setPage(pages)}>»</button>
              <select value={size} onChange={(e) => { setSize(Number(e.target.value)); setPage(1); }}>
                {[10, 25, 50].map((n) => <option key={n} value={n}>{n}</option>)}
              </select>
            </div>
          </>
        )}
      </Card>
    </>
  );
}

function ActivityForm({ options, activity, onCancel, onSaved }: {
  options: Options; activity: Activity | null; onCancel: () => void; onSaved: (a: Activity) => void;
}) {
  // From the patient screen (Send Message / New Task): /crm/add?patient=<id>&name=<label>&type=<type>&followUp=<days>
  const [params] = useSearchParams();
  const fromPatient = !activity && params.get('patient') ? { id: params.get('patient') as string, label: params.get('name') ?? '' } : null;
  const askedType = params.get('type');
  const followUpDays = Number(params.get('followUp') ?? '');
  const followUp = !activity && followUpDays > 0
    ? new Date(Date.now() + followUpDays * 86400000).toISOString().slice(0, 10) : '';
  const [form, setForm] = useState({
    type: activity?.type ?? (askedType && options.types.includes(askedType) ? askedType : options.types[0]),
    activityDate: activity?.activityDate ?? todayIso(), followUpDate: activity?.followUpDate ?? followUp,
    facility: activity?.facility ?? '', physician: activity?.physician ?? '', therapist: activity?.therapist ?? '',
    user: activity?.user ?? options.me, note: activity?.note ?? '',
  });
  const [patient, setPatient] = useState<{ id: string; label: string } | null>(
    activity?.patientId ? { id: activity.patientId, label: activity.patientName ?? '' } : fromPatient);
  const [q, setQ] = useState('');
  const [hits, setHits] = useState<PatientSummary[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const set = (k: keyof typeof form) => (e: { target: { value: string } }) => setForm({ ...form, [k]: e.target.value });

  async function find(text: string) {
    setQ(text);
    setHits(text.trim().length >= 2 ? (await getJson<PatientSummary[]>(`/patients?q=${encodeURIComponent(text)}`)).slice(0, 6) : []);
  }
  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const body = { ...form, followUpDate: form.followUpDate || null, patientId: patient?.id ?? null };
      onSaved(await postJson<Activity>(activity ? `/crm/activities/${activity.id}` : '/crm/activities', body));
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  }

  return (
    <Card title={activity ? `Edit activity ${activity.id}` : 'Add new activity'}>
      <form className="order-form" onSubmit={submit}>
        <div className="fields">
          <label>Activity type<select value={form.type} onChange={set('type')}>{options.types.map((t) => <option key={t}>{t}</option>)}</select></label>
          <label>Activity date<input type="date" value={form.activityDate} onChange={set('activityDate')} required /></label>
          <label>Follow up date<input type="date" value={form.followUpDate} onChange={set('followUpDate')} min={form.activityDate} /></label>
          <label>User<input value={form.user} onChange={set('user')} maxLength={80} /></label>
          <label>Facility<input list="crm-facilities" value={form.facility} onChange={set('facility')} maxLength={80} /></label>
          <label>Physician<input list="crm-physicians" value={form.physician} onChange={set('physician')} maxLength={80} /></label>
          <label>Therapist<input list="crm-therapists" value={form.therapist} onChange={set('therapist')} maxLength={80} /></label>
          <label>Patient (optional)
            {patient ? (
              <span className="picked-patient">{patient.label}<button type="button" className="link" onClick={() => setPatient(null)}>clear</button></span>
            ) : (
              <span className="po-picker">
                <input value={q} onChange={(e) => void find(e.target.value)} placeholder="Name or #" />
                {!!hits.length && (
                  <ul className="picker">{hits.map((p) => (
                    <li key={p.id}><button type="button" onClick={() => { setPatient({ id: p.id, label: `${p.firstName} ${p.lastName}` }); setHits([]); setQ(''); }}>
                      # {p.patientNo} | {p.lastName}, {p.firstName}</button></li>
                  ))}</ul>
                )}
              </span>
            )}
          </label>
          <label className="wide">Note<input value={form.note} onChange={set('note')} maxLength={1000} placeholder="e.g. Left VM for copy of physician notes." /></label>
        </div>
        <datalist id="crm-facilities">{options.facilities.map((x) => <option key={x} value={x} />)}</datalist>
        <datalist id="crm-physicians">{options.physicians.map((x) => <option key={x} value={x} />)}</datalist>
        <datalist id="crm-therapists">{options.therapists.map((x) => <option key={x} value={x} />)}</datalist>
        <div className="actions">
          <button type="button" onClick={onCancel} disabled={busy}>Cancel</button>
          <button className="primary" disabled={busy}>{activity ? 'Save changes' : 'Add activity'}</button>
        </div>
        {error && <p className="error">{error}</p>}
      </form>
    </Card>
  );
}
