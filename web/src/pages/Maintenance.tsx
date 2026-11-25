import { useEffect, useMemo, useState } from 'react';
import { useParams } from 'react-router';
import { deleteJson, getJson, postJson, useApi } from '../api';
import { Status } from '../components';
import { dateTime } from '../format';
import { useSession } from '../session';

// Nymbl mock-up: Maintenance → Billing → AR Adjustments (and Claim Statuses, ERA Reason Codes, Device Types).
// One editor for every list: search, Active/Inactive, the list on the left, the record on the right with
// Audit History, Delete, Edit and New.

interface Field { key: string; label: string; type: 'text' | 'select' | 'bool'; options?: string[]; required?: boolean; patternHelp?: string }
interface Row { id: number; name: string; active: boolean; updatedAt: string; [k: string]: unknown }
interface ListData { key: string; title: string; group: string; nameLabel: string; help?: string; fields: Field[]; rows: Row[] }
interface History { at: string; actor: string; action: string; changes: Record<string, unknown> }

type Mode = { kind: 'view' } | { kind: 'edit' } | { kind: 'new' } | { kind: 'history' };

export default function Maintenance() {
  const { list = 'ar-adjustments' } = useParams();
  const { can } = useSession();
  const canEdit = can('billing.write');
  const data = useApi<ListData>(`/maintenance/${list}`);
  const [q, setQ] = useState('');
  const [applied, setApplied] = useState('');
  const [show, setShow] = useState<'active' | 'inactive' | 'all'>('all');
  const [selected, setSelected] = useState<number | null>(null);
  const [mode, setMode] = useState<Mode>({ kind: 'view' });
  const [form, setForm] = useState<Record<string, unknown>>({});
  const [history, setHistory] = useState<History[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => { setSelected(null); setMode({ kind: 'view' }); setApplied(''); setQ(''); }, [list]);
  const d = data.data;
  const rows = useMemo(() => (d?.rows ?? [])
    .filter((r) => show === 'all' || (show === 'active' ? r.active : !r.active))
    .filter((r) => !applied || [r.name, ...d!.fields.map((f) => String(r[f.key] ?? ''))].some((v) => v.toLowerCase().includes(applied.toLowerCase()))),
  [d, show, applied]);
  const current = d?.rows.find((r) => r.id === selected) ?? null;

  function pick(r: Row) { setSelected(r.id); setMode({ kind: 'view' }); setError(null); }
  function startNew() {
    if (!d) return;
    setForm({ name: '', active: true, ...Object.fromEntries(d.fields.map((f) => [f.key, f.type === 'bool' ? false : ''])) });
    setMode({ kind: 'new' }); setError(null);
  }
  function startEdit() { if (current) { setForm({ ...current }); setMode({ kind: 'edit' }); setError(null); } }
  async function showHistory() {
    if (!current) return;
    setHistory(await getJson<History[]>(`/maintenance/${list}/${current.id}/history`));
    setMode({ kind: 'history' });
  }
  async function save() {
    setBusy(true); setError(null);
    try {
      const saved = await postJson<Row>(mode.kind === 'new' ? `/maintenance/${list}` : `/maintenance/${list}/${current!.id}`, form);
      data.setData({ ...d!, rows: [...d!.rows.filter((r) => r.id !== saved.id), saved].sort((a, b) => a.name.localeCompare(b.name)) });
      setSelected(saved.id); setMode({ kind: 'view' });
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  }
  async function remove() {
    if (!current || !confirm(`Delete "${current.name}"? This is kept in the audit history.`)) return;
    setBusy(true); setError(null);
    try {
      await deleteJson(`/maintenance/${list}/${current.id}`);
      data.setData({ ...d!, rows: d!.rows.filter((r) => r.id !== current.id) });
      setSelected(null); setMode({ kind: 'view' });
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  }

  const editing = mode.kind === 'edit' || mode.kind === 'new';
  const values = editing ? form : (current ?? {});
  const set = (k: string, v: unknown) => setForm({ ...form, [k]: v });

  return (
    <>
      <h1 className="page-title">Maintenance <small>{d?.title ?? ''}</small></h1>
      <div className="crumbs">
        <span className="crumb-home">⌂ Clinic</span>
        <span className="muted">›</span><span className="muted">Maintenance</span>
        <span className="muted">›</span><span>{d?.title ?? ''}</span>
      </div>
      <Status {...data} />
      {d && (
        <>
          <form className="card mnt-search" onSubmit={(e) => { e.preventDefault(); setApplied(q.trim()); }}>
            <label>Search by keywords<input value={q} onChange={(e) => setQ(e.target.value)} /></label>
            <fieldset className="mnt-radios">
              <legend>Show active or inactive status</legend>
              {(['active', 'inactive', 'all'] as const).map((s) => (
                <label key={s}><input type="radio" name="show" checked={show === s} onChange={() => setShow(s)} /> {s === 'all' ? 'Active & Inactive' : s[0].toUpperCase() + s.slice(1)}</label>
              ))}
            </fieldset>
            <label>Matches displayed<input readOnly value={rows.length} /></label>
            <div className="mnt-search-btn"><button>⌕ Search</button></div>
          </form>

          <div className="mnt-panes">
            <div className="mnt-list">
              <div className="mnt-list-head">{d.title}</div>
              <ul>
                {rows.map((r) => (
                  <li key={r.id}>
                    <button type="button" className={`${r.id === selected ? 'on' : ''}${r.active ? '' : ' inactive'}`} onClick={() => pick(r)}>
                      {r.name}{!r.active && <span className="mnt-inactive"> (inactive)</span>}
                    </button>
                  </li>
                ))}
                {!rows.length && <li className="muted small mnt-empty">Nothing matches.</li>}
              </ul>
            </div>

            <div className="mnt-detail">
              <div className="mnt-buttons">
                <button className="mnt-history" disabled={!current || editing} onClick={() => void showHistory()}>↺ Audit History</button>
                {canEdit && <button className="mnt-delete" disabled={!current || editing || busy} onClick={() => void remove()}>Delete</button>}
                {canEdit && <button className="mnt-edit" disabled={!current || editing} onClick={startEdit}>✎ Edit</button>}
                {canEdit && <button className="mnt-new" disabled={editing} onClick={startNew}>+ New</button>}
              </div>
              {error && <p className="error">{error}</p>}

              {mode.kind === 'history' && history ? (
                <div className="mnt-hist">
                  <h3>Audit history · {current?.name}</h3>
                  <table className="grid compact">
                    <thead><tr><th>When</th><th>Who</th><th>What</th><th>Changes</th></tr></thead>
                    <tbody>
                      {history.map((h, i) => (
                        <tr key={i}>
                          <td className="nowrap">{dateTime(h.at)}</td><td>{h.actor}</td><td>{h.action}</td>
                          <td className="small">{Object.entries(h.changes).map(([k, v]) => (
                            <div key={k}><b>{k}</b>: {Array.isArray(v) ? <>{String(v[0] ?? '—')} → {String(v[1] ?? '—')}</> : String(v)}</div>
                          ))}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  <div className="actions"><button onClick={() => setMode({ kind: 'view' })}>Back</button></div>
                </div>
              ) : (
                <div className="mnt-form">
                  {mode.kind === 'new' && <h3>New {d.title.replace(/s$/, '').toLowerCase()}</h3>}
                  <label className="wide">{d.nameLabel}
                    <input value={String(values.name ?? '')} readOnly={!editing} onChange={(e) => set('name', e.target.value)} maxLength={80} />
                  </label>
                  {d.fields.map((f) => (
                    f.type === 'bool' ? (
                      <label key={f.key} className="mnt-check">
                        <input type="checkbox" checked={!!values[f.key]} disabled={!editing} onChange={(e) => set(f.key, e.target.checked)} /> {f.label}
                      </label>
                    ) : f.type === 'select' ? (
                      <label key={f.key}>{f.label}
                        <select value={String(values[f.key] ?? '')} disabled={!editing} onChange={(e) => set(f.key, e.target.value)}>
                          <option value="">Select an option</option>
                          {f.options!.map((o) => <option key={o}>{o}</option>)}
                        </select>
                      </label>
                    ) : (
                      <label key={f.key}>{f.label}
                        <input value={String(values[f.key] ?? '')} readOnly={!editing} onChange={(e) => set(f.key, e.target.value)}
                          placeholder={editing ? f.patternHelp : undefined} />
                      </label>
                    )
                  ))}
                  <label className="mnt-check"><input type="checkbox" checked={!!values.active} disabled={!editing} onChange={(e) => set('active', e.target.checked)} /> Active?</label>
                  {editing && (
                    <div className="actions">
                      <button type="button" onClick={() => setMode({ kind: 'view' })} disabled={busy}>Cancel</button>
                      <button className="primary" onClick={() => void save()} disabled={busy}>Save</button>
                    </div>
                  )}
                  {!current && !editing && <p className="muted">Pick an entry on the left{canEdit ? ', or click New' : ''}.</p>}
                  {d.help && (
                    <div className="mnt-help">
                      <h3>{list === 'ar-adjustments' ? 'G/L Account Placeholders' : 'About this list'}</h3>
                      {list === 'ar-adjustments' && (
                        <>
                          <p>&amp;b&amp; – Branch account placeholder</p>
                          <p>&amp;dt&amp; – Device type account placeholder (see Device Types)</p>
                        </>
                      )}
                      <p><b>{d.help}</b></p>
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        </>
      )}
    </>
  );
}
