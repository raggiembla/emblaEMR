import { useState } from 'react';
import { postJson, useApi } from '../api';
import { Status } from '../components';
import { date, dateTime } from '../format';
import { useSession } from '../session';

// Nymbl mock-up: Patient → Medical History (30.11.2026, from two screenshots). Nymbl's intake form, read-only until
// Edit. Better than the screenshots: suggestions from the clinical record next to the fields (conditions that match
// a checkbox, latest height and weight, amputation procedures, diagnosis codes used on prescriptions), last visit
// and last delivery taken from the EMR, and the Audit History shows who changed which part.

type Row = Record<string, string>;
interface Form {
  conditions: string[]; otherConditions: string; medications: string;
  heightFt: number | null; heightIn: number | null; weightLb: number | null; shoeSize: string; footLength: string;
  referringPhysician: string; lastSurgeryDate: string; dx: string[];
  amputations: Row[]; traumas: Row[]; falls: Row[]; therapy: Row[];
  priorDevice: boolean | null; priorDeviceWhen: string; priorDeviceWhyStopped: string; additionalInfo: string;
}
interface Data {
  form: Form; updatedAt: string | null; updatedBy: string | null;
  conditionList: { key: string; label: string }[];
  record: {
    conditions: { key: string; found: string[] }[];
    height: { ft: number; in: number; date: string } | null;
    weight: { lb: number; date: string } | null;
    amputations: { date: string; description: string }[];
    dxUsed: { code: string; description: string | null; icd10: boolean }[];
    lastVisit: string | null; lastDelivery: string | null;
  };
  log: { at: string; actor: string | null; changed: string[] }[];
}
type TableKey = 'amputations' | 'traumas' | 'falls' | 'therapy';
const TABLES: { key: TableKey; title: string; empty: string; cols: [string, string, 'date'?][] }[] = [
  { key: 'amputations', title: 'Amputations', empty: 'No amputations were found', cols: [['date', 'Date', 'date'], ['cause', 'Cause'], ['surgeon', 'Surgeon'], ['notes', 'Notes']] },
  { key: 'traumas', title: 'Traumas', empty: 'No traumas were found', cols: [['date', 'Date', 'date'], ['cause', 'Cause'], ['surgeon', 'Surgeon'], ['notes', 'Notes']] },
  { key: 'falls', title: 'Falls', empty: 'No falls were found', cols: [['date', 'Date', 'date'], ['notes', 'Notes']] },
  { key: 'therapy', title: 'Therapy History', empty: 'No therapy history found', cols: [['type', 'Type'], ['facility', 'Facility'], ['therapist', 'Therapist'], ['startDate', 'Start Date', 'date'], ['endDate', 'End Date', 'date']] },
];
const PART: Record<string, string> = {
  conditions: 'conditions checklist', otherConditions: 'other conditions', medications: 'medications', heightFt: 'height',
  heightIn: 'height', weightLb: 'weight', shoeSize: 'shoe size', footLength: 'foot length', referringPhysician: 'referring physician',
  lastSurgeryDate: 'last surgery date', dx: 'diagnosis codes', amputations: 'amputations', traumas: 'traumas', falls: 'falls',
  therapy: 'therapy history', priorDevice: 'prior device', priorDeviceWhen: 'prior device', priorDeviceWhyStopped: 'prior device',
  additionalInfo: 'additional info',
};

export default function MedicalHistoryForm({ id }: { id: string }) {
  const { can } = useSession();
  const canEdit = can('patients.write') && can('clinical.read');
  const api = useApi<Data>(`/patients/${id}/medical-history`);
  const [draft, setDraft] = useState<Form | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [showLog, setShowLog] = useState(false);
  const d = api.data;
  if (!d) return <Status {...api} />;

  const editing = draft !== null;
  const f = draft ?? d.form;
  const set = (patch: Partial<Form>) => setDraft((x) => ({ ...(x ?? d.form), ...patch }));
  const setTable = (key: TableKey, rows: Row[]) => set({ [key]: rows } as Partial<Form>);
  const suggested = new Map(d.record.conditions.map((c) => [c.key, c.found]));
  const missingSuggested = d.record.conditions.filter((c) => !f.conditions.includes(c.key));
  const num = (v: string) => (v === '' ? null : Number(v));

  async function save() {
    if (!draft) return;
    setSaving(true);
    setError(null);
    try {
      api.setData(await postJson<Data>(`/patients/${id}/medical-history`, draft));
      setDraft(null);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSaving(false);
    }
  }

  const input = (value: string, onChange: (v: string) => void, props: { type?: string; placeholder?: string } = {}) =>
    <input value={value} disabled={!editing} onChange={(e) => onChange(e.target.value)} {...props} />;

  return (
    <div className="mh">
      {error && <p className="error">{error}</p>}
      <p className="mh-q">Have you experienced any of the following?</p>
      <div className="mh-checks">
        {d.conditionList.map((c) => (
          <label key={c.key} className={suggested.has(c.key) ? 'suggested' : ''}>
            <input type="checkbox" disabled={!editing} checked={f.conditions.includes(c.key)}
              onChange={(e) => set({ conditions: e.target.checked ? [...f.conditions, c.key] : f.conditions.filter((k) => k !== c.key) })} />
            {c.label}
            {suggested.has(c.key) && <span className="mh-rec" title={`In the clinical record: ${suggested.get(c.key)!.join('; ')}`}>record</span>}
          </label>
        ))}
      </div>
      {editing && missingSuggested.length > 0 && (
        <button className="mh-suggest" onClick={() => set({ conditions: [...f.conditions, ...missingSuggested.map((c) => c.key)] })}>
          Tick the {missingSuggested.length} found in the clinical record
        </button>
      )}

      <label className="mh-field">List any other conditions that might affect your treatment
        {input(f.otherConditions, (v) => set({ otherConditions: v }))}</label>
      <label className="mh-field">Medications you are currently taking that might affect your treatment
        {input(f.medications, (v) => set({ medications: v }))}</label>

      <div className="mh-grid">
        <label className="mh-field">Current Height
          <span className="mh-unit">
            <input inputMode="numeric" disabled={!editing} value={f.heightFt ?? ''} onChange={(e) => set({ heightFt: num(e.target.value) })} /><i>ft</i>
            <input inputMode="decimal" disabled={!editing} value={f.heightIn ?? ''} onChange={(e) => set({ heightIn: num(e.target.value) })} /><i>in</i>
          </span>
          {d.record.height && (f.heightFt !== d.record.height.ft || f.heightIn !== d.record.height.in) && (
            <small>Record: {d.record.height.ft}' {d.record.height.in}" ({date(d.record.height.date)})
              {editing && <button className="link" onClick={() => set({ heightFt: d.record.height!.ft, heightIn: d.record.height!.in })}>use</button>}</small>
          )}
        </label>
        <label className="mh-field">Current Weight
          <span className="mh-unit"><input inputMode="decimal" disabled={!editing} value={f.weightLb ?? ''} onChange={(e) => set({ weightLb: num(e.target.value) })} /><i>lb</i></span>
          {d.record.weight && f.weightLb !== d.record.weight.lb && (
            <small>Record: {d.record.weight.lb} lb ({date(d.record.weight.date)})
              {editing && <button className="link" onClick={() => set({ weightLb: d.record.weight!.lb })}>use</button>}</small>
          )}
        </label>
        <label className="mh-field">Shoe Size{input(f.shoeSize, (v) => set({ shoeSize: v }))}</label>
        <label className="mh-field">Foot Length{input(f.footLength, (v) => set({ footLength: v }), { placeholder: 'e.g. 26 cm' })}</label>
        <label className="mh-field wide">Referring Physician{input(f.referringPhysician, (v) => set({ referringPhysician: v }), { placeholder: 'Enter a physician…' })}</label>
        <label className="mh-field">Last Visit<input disabled value={d.record.lastVisit ? date(d.record.lastVisit) : ''} title="From the EMR's visits" /></label>
        <label className="mh-field">Last Delivery<input disabled value={d.record.lastDelivery ? date(d.record.lastDelivery) : ''} title="From the EMR's delivered prescriptions" /></label>
        <label className="mh-field">Last Surgery Date{input(f.lastSurgeryDate, (v) => set({ lastSurgeryDate: v }), { type: 'date' })}</label>
      </div>

      <h3 className="pc-h">Diagnosis Codes</h3>
      <div className="mh-dx">
        {[0, 1, 2, 3].map((i) => (
          <label key={i} className="mh-field">Main DX Code {i + 1}
            {input(f.dx[i] ?? '', (v) => set({ dx: f.dx.map((x, j) => (j === i ? v.toUpperCase() : x)) }), { placeholder: editing ? 'ICD-10, e.g. E11.9' : '' })}</label>
        ))}
      </div>
      {d.record.dxUsed.length > 0 && (
        <p className="muted small">On this patient's prescriptions:{' '}
          {d.record.dxUsed.map((x) => (
            <button key={x.code} className="mh-chip" disabled={!editing || !x.icd10 || f.dx.includes(x.code)}
              title={`${x.description ?? ''}${x.icd10 ? '' : ' (SNOMED CT, not ICD-10: the claim needs the ICD-10 code)'}`}
              onClick={() => { const at = f.dx.findIndex((v) => !v); if (at >= 0) set({ dx: f.dx.map((v, j) => (j === at ? x.code : v)) }); }}>
              {x.code}{!x.icd10 && ' SNOMED'}
            </button>
          ))}
        </p>
      )}

      {TABLES.map((t) => (
        <section key={t.key}>
          <h3 className="pc-h">{t.title}</h3>
          <table className="mh-table">
            <thead><tr>{t.cols.map(([, label]) => <th key={label}>{label}</th>)}{editing && <th />}</tr></thead>
            <tbody>
              {f[t.key].map((r, i) => (
                <tr key={i}>
                  {t.cols.map(([k, , type]) => (
                    <td key={k}>{editing
                      ? <input type={type ?? 'text'} value={r[k] ?? ''} onChange={(e) => setTable(t.key, f[t.key].map((x, j) => (j === i ? { ...x, [k]: e.target.value } : x)))} />
                      : (type === 'date' && r[k] ? date(r[k]) : r[k])}</td>
                  ))}
                  {editing && <td><button className="link danger" onClick={() => setTable(t.key, f[t.key].filter((_, j) => j !== i))}>remove</button></td>}
                </tr>
              ))}
              {!f[t.key].length && <tr className="mh-empty"><td colSpan={t.cols.length + (editing ? 1 : 0)}>{t.empty}</td></tr>}
            </tbody>
          </table>
          {editing && <button className="link" onClick={() => setTable(t.key, [...f[t.key], {}])}>+ Add</button>}
          {t.key === 'amputations' && d.record.amputations.length > 0 && (
            <p className="muted small">In the clinical record: {d.record.amputations.map((a) => `${a.description} (${date(a.date)})`).join('; ')}
              {editing && <> <button className="link" onClick={() => set({ amputations: [...f.amputations, ...d.record.amputations.map((a) => ({ date: a.date.slice(0, 10), cause: '', surgeon: '', notes: a.description }))] })}>add these</button></>}
            </p>
          )}
        </section>
      ))}

      <div className="mh-grid">
        <div className="mh-field wide">Have you ever received any orthotic/prosthetic items such as braces, shoe inserts, splints, etc?
          <span className="mh-radio">
            <label><input type="radio" disabled={!editing} checked={f.priorDevice === true} onChange={() => set({ priorDevice: true })} /> Yes</label>
            <label><input type="radio" disabled={!editing} checked={f.priorDevice === false} onChange={() => set({ priorDevice: false })} /> No</label>
          </span>
        </div>
        <label className="mh-field">When?<input type="date" disabled={!editing || f.priorDevice !== true} value={f.priorDeviceWhen} onChange={(e) => set({ priorDeviceWhen: e.target.value })} /></label>
      </div>
      <label className="mh-field">Why are you no longer using the device?
        <input disabled={!editing || f.priorDevice !== true} value={f.priorDeviceWhyStopped} onChange={(e) => set({ priorDeviceWhyStopped: e.target.value })} /></label>
      <label className="mh-field">Additional Info
        <textarea rows={4} disabled={!editing} value={f.additionalInfo} onChange={(e) => set({ additionalInfo: e.target.value })} /></label>

      <div className="mh-footer">
        <button className="pc-btn red" onClick={() => setShowLog((s) => !s)}>↺ Audit History</button>
        <button className="pc-btn orange" disabled title="Texting the form to the patient is not in the mock-up">Text Medical History Form</button>
        <span className="muted small">{d.updatedAt ? `Last changed ${dateTime(d.updatedAt)} by ${d.updatedBy ?? '?'}` : 'Not filled in yet'}</span>
        <span style={{ flex: 1 }} />
        {canEdit && !editing && <button className="pc-btn blue" onClick={() => setDraft(d.form)}>✎ Edit</button>}
        {editing && <button onClick={() => { setDraft(null); setError(null); }}>Cancel</button>}
        {editing && <button className="primary" disabled={saving} onClick={save}>{saving ? 'Saving…' : 'Save'}</button>}
      </div>
      {showLog && (
        <ul className="mh-log">
          {d.log.map((l, i) => <li key={i}>{dateTime(l.at)} · {l.actor}: {[...new Set(l.changed.map((c) => PART[c] ?? c))].join(', ')}</li>)}
          {!d.log.length && <li className="muted">No changes yet.</li>}
        </ul>
      )}
    </div>
  );
}
