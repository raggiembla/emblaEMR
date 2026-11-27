import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { deleteJson, postJson, useApi } from '../api';
import { Card, Status } from '../components';
import { dateTime } from '../format';
import { useSession } from '../session';

// Nymbl mock-up: Questionnaire → Form Bank and Question Bank (27.11.2026). Questions live in the bank with their own
// numbers (a follow-up names its parent, Nymbl's "Parent #"); a form is an ordered list of bank questions. Better than
// the screenshots: question count and last change, search, "used in" per question, a live preview while editing, and
// new questions made right in the form editor. Nothing goes to Business Central.

type QType = 'text' | 'longtext' | 'number' | 'yesno' | 'choice' | 'multi' | 'scale' | 'date';
interface BankQuestion {
  id: number; type: QType; label: string; options: string[] | null; help: string | null;
  min: number | null; max: number | null; parentId: number | null; updatedAt: string;
  usedIn?: { id: number; name: string }[];
}
interface FormQuestion extends BankQuestion { questionId: number; required: boolean }
interface FormSummary { id: number; name: string; description: string | null; questionCount: number; updatedAt: string; updatedBy: string | null }
interface Form extends FormSummary { questions: FormQuestion[] }

const TYPE_LABEL: Record<QType, string> = {
  text: 'Text', longtext: 'Long Text', number: 'Number', yesno: 'Yes/No', choice: 'Single Selection',
  multi: 'Multiple Selection', scale: 'Scale/Range', date: 'Date',
};
const TYPES = Object.keys(TYPE_LABEL) as QType[];
const hasOptions = (t: QType) => t === 'choice' || t === 'multi';

function Crumbs({ here }: { here: string }) {
  return (
    <div className="crumbs">
      <span className="crumb-home">⌂ Clinic</span>
      <span className="muted">›</span><span className="muted">Questionnaire</span>
      <span className="muted">›</span><span>{here}</span>
    </div>
  );
}

// ---------------------------------------------------------------- Form Bank

export function FormBank() {
  const navigate = useNavigate();
  const { can } = useSession();
  const canEdit = can('orders.write');
  const list = useApi<FormSummary[]>('/forms');
  const [q, setQ] = useState('');
  const [error, setError] = useState<string | null>(null);
  const rows = useMemo(() => (list.data ?? []).filter((f) => !q.trim()
    || `${f.id} ${f.name} ${f.description ?? ''}`.toLowerCase().includes(q.trim().toLowerCase())), [list.data, q]);

  async function remove(f: FormSummary) {
    if (!confirm(`Delete form ${f.id} ${f.name}? Its number is not reused.`)) return;
    setError(null);
    try {
      await deleteJson(`/forms/${f.id}`);
      list.setData((list.data ?? []).filter((x) => x.id !== f.id));
    } catch (e) { setError((e as Error).message); }
  }

  return (
    <>
      <h1 className="page-title">Questionnaire <small>Form Bank</small></h1>
      <Crumbs here="Form Bank" />
      <div className="toolbar">
        {canEdit && <button className="primary" onClick={() => navigate('/questionnaire/forms/new')}>Create Form</button>}
        <input className="qn-search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search forms" />
        <span className="muted small">{rows.length} forms</span>
      </div>
      {error && <p className="error">{error}</p>}
      <Status {...list} />
      {list.data && (
        <table className="grid clickable qn-table">
          <thead><tr><th>Form #</th><th>Name</th><th className="num">Questions</th><th>Last changed</th><th>Actions</th></tr></thead>
          <tbody>
            {rows.map((f) => (
              <tr key={f.id} onClick={() => navigate(`/questionnaire/forms/${f.id}`)}>
                <td className="qn-no">{f.id}</td>
                <td>
                  <Link to={`/questionnaire/forms/${f.id}`} className="qn-name" onClick={(e) => e.stopPropagation()}>{f.name}</Link>
                  {f.description && <div className="muted small">{f.description}</div>}
                </td>
                <td className="num">{f.questionCount}</td>
                <td className="small nowrap">{dateTime(f.updatedAt)}{f.updatedBy && f.updatedBy !== 'seed' ? ` · ${f.updatedBy}` : ''}</td>
                <td className="qn-actions" onClick={(e) => e.stopPropagation()}>
                  <button type="button" className="qn-edit" title={canEdit ? 'Edit' : 'Open'} onClick={() => navigate(`/questionnaire/forms/${f.id}`)}>✎</button>
                  {canEdit && <button type="button" className="qn-delete" title="Delete" onClick={() => void remove(f)}>🗑</button>}
                </td>
              </tr>
            ))}
            {!rows.length && <tr><td colSpan={5} className="po-none">No forms found.</td></tr>}
          </tbody>
        </table>
      )}
    </>
  );
}

// ---------------------------------------------------------------- Question editor (bank and form editor)

type Draft = { type: QType; label: string; options: string[]; help: string; min: string; max: string; parentId: string };
const emptyDraft = (): Draft => ({ type: 'text', label: '', options: ['', ''], help: '', min: '1', max: '100', parentId: '' });
const toDraft = (q: BankQuestion): Draft => ({
  type: q.type, label: q.label, options: q.options ?? ['', ''], help: q.help ?? '',
  min: String(q.min ?? 1), max: String(q.max ?? 100), parentId: q.parentId ? String(q.parentId) : '',
});

function QuestionEditor({ initial, bank, selfId, note, onSaved, onCancel }: {
  initial: Draft; bank: BankQuestion[]; selfId: number | null; note?: string;
  onSaved: (q: BankQuestion) => void; onCancel: () => void;
}) {
  const [d, setD] = useState<Draft>(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const set = (patch: Partial<Draft>) => setD((old) => ({ ...old, ...patch }));

  async function save() {
    setBusy(true); setError(null);
    try {
      const body = {
        type: d.type, label: d.label, help: d.help,
        options: hasOptions(d.type) ? d.options : null,
        min: d.type === 'scale' ? Number(d.min) : null, max: d.type === 'scale' ? Number(d.max) : null,
        parentId: d.parentId ? Number(d.parentId) : null,
      };
      onSaved(await postJson<BankQuestion>(selfId ? `/form-questions/${selfId}` : '/form-questions', body));
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  }

  return (
    <div className="qn-qedit">
      <h3>{selfId ? `Edit question ${selfId}` : 'Create question'}</h3>
      {note && <p className="qn-note">{note}</p>}
      <div className="qn-qedit-grid">
        <label>Type
          <select value={d.type} onChange={(e) => set({ type: e.target.value as QType })}>
            {TYPES.map((t) => <option key={t} value={t}>{TYPE_LABEL[t]}</option>)}
          </select>
        </label>
        <label>Parent # (follow-up of)
          <select value={d.parentId} onChange={(e) => set({ parentId: e.target.value })}>
            <option value="">None</option>
            {bank.filter((b) => b.id !== selfId).map((b) => <option key={b.id} value={b.id}>{b.id}. {b.label.slice(0, 70)}</option>)}
          </select>
        </label>
        <label className="qn-wide">Question<textarea rows={2} value={d.label} onChange={(e) => set({ label: e.target.value })} maxLength={300} /></label>
        {d.type === 'scale' && (
          <>
            <label>From<input type="number" value={d.min} onChange={(e) => set({ min: e.target.value })} /></label>
            <label>To<input type="number" value={d.max} onChange={(e) => set({ max: e.target.value })} /></label>
          </>
        )}
        {hasOptions(d.type) && (
          <div className="qn-wide qn-options">
            {d.options.map((o, k) => (
              <span key={k} className="qn-option">
                <input value={o} placeholder={`Option ${k + 1}`} onChange={(e) => set({ options: d.options.map((x, m) => (m === k ? e.target.value : x)) })} />
                <button type="button" title="Remove option" onClick={() => set({ options: d.options.filter((_, m) => m !== k) })}>✕</button>
              </span>
            ))}
            <button type="button" onClick={() => set({ options: [...d.options, ''] })}>+ Option</button>
          </div>
        )}
        <label className="qn-wide">Help text (optional)<input value={d.help} onChange={(e) => set({ help: e.target.value })} maxLength={300} /></label>
      </div>
      {error && <p className="error">{error}</p>}
      <div className="actions">
        <button type="button" onClick={onCancel} disabled={busy}>Cancel</button>
        <button type="button" className="primary" onClick={() => void save()} disabled={busy}>{busy ? 'Saving…' : 'Save question'}</button>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- Form editor

const EMPTY: Form = { id: 0, name: '', description: '', questionCount: 0, updatedAt: '', updatedBy: null, questions: [] };

export function FormEditor() {
  const { id } = useParams();
  const isNew = !id || id === 'new';
  const navigate = useNavigate();
  const { can } = useSession();
  const canEdit = can('orders.write');
  const loaded = useApi<Form>(isNew ? null : `/forms/${id}`);
  const bank = useApi<BankQuestion[]>('/form-questions');
  const [form, setForm] = useState<Form>(EMPTY);
  const [creating, setCreating] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  useEffect(() => { if (loaded.data) setForm(loaded.data); }, [loaded.data]);
  useEffect(() => { if (isNew) setForm(EMPTY); }, [isNew]);

  const change = (f: (old: Form) => Form) => { setSaved(false); setForm(f); };
  const move = (i: number, d: -1 | 1) => change((f) => {
    const qs = [...f.questions];
    const j = i + d;
    if (j < 0 || j >= qs.length) return f;
    [qs[i], qs[j]] = [qs[j], qs[i]];
    return { ...f, questions: qs };
  });
  const addFromBank = (q: BankQuestion) => change((f) => (f.questions.some((x) => x.questionId === q.id)
    ? f : { ...f, questions: [...f.questions, { ...q, questionId: q.id, required: false }] }));
  const onForm = new Set(form.questions.map((q) => q.questionId));

  async function save() {
    setBusy(true); setError(null);
    try {
      const body = { name: form.name, description: form.description, questions: form.questions.map((q) => ({ questionId: q.questionId, required: q.required })) };
      const out = await postJson<Form>(isNew ? '/forms' : `/forms/${form.id}`, body);
      setForm(out); setSaved(true);
      if (isNew) navigate(`/questionnaire/forms/${out.id}`, { replace: true });
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  }

  if (!isNew && !loaded.data) return <Status {...loaded} />;
  const readOnly = !canEdit;

  return (
    <>
      <div className="toolbar">
        <h1 className="page-title">Questionnaire <small>{isNew ? 'Create Form' : `Form ${form.id}`}</small></h1>
        <span style={{ flex: 1 }} />
        <Link to="/questionnaire/forms" className="back">⌃ Form Bank</Link>
      </div>
      <Crumbs here={isNew ? 'Create Form' : form.name} />
      <div className="qn-editor">
        <Card title={readOnly ? 'Form (read only: CPOs edit forms)' : 'Form'}>
          <div className="qn-fields">
            <label>Name<input value={form.name} readOnly={readOnly} maxLength={80} onChange={(e) => change((f) => ({ ...f, name: e.target.value }))} /></label>
            <label>Description<input value={form.description ?? ''} readOnly={readOnly} maxLength={500}
              onChange={(e) => change((f) => ({ ...f, description: e.target.value }))} /></label>
          </div>
          <h3 className="qn-h">Questions ({form.questions.length})</h3>
          <ol className="qn-questions">
            {form.questions.map((q, i) => (
              <li key={q.questionId} className={`qn-q${q.parentId ? ' qn-child' : ''}`}>
                <div className="qn-q-row">
                  <span className="qn-qno" title="Question # in the Question Bank">#{q.questionId}</span>
                  <span className="qn-qlabel">{q.label}<span className="muted small"> · {TYPE_LABEL[q.type]}{q.type === 'scale' ? ` ${q.min}–${q.max}` : ''}
                    {q.parentId ? ` · follow-up of #${q.parentId}` : ''}</span></span>
                  <label className="qn-req"><input type="checkbox" checked={q.required} disabled={readOnly}
                    onChange={(e) => change((f) => ({ ...f, questions: f.questions.map((x, j) => (j === i ? { ...x, required: e.target.checked } : x)) }))} /> Required</label>
                  {!readOnly && (
                    <span className="qn-q-tools">
                      <button type="button" title="Up" disabled={i === 0} onClick={() => move(i, -1)}>↑</button>
                      <button type="button" title="Down" disabled={i === form.questions.length - 1} onClick={() => move(i, 1)}>↓</button>
                      <button type="button" title="Take off the form (stays in the Question Bank)" className="qn-delete"
                        onClick={() => change((f) => ({ ...f, questions: f.questions.filter((_, j) => j !== i) }))}>✕</button>
                    </span>
                  )}
                </div>
              </li>
            ))}
          </ol>
          {!readOnly && !creating && (
            <div className="qn-add">
              <select value="" onChange={(e) => { const b = bank.data?.find((x) => x.id === Number(e.target.value)); if (b) addFromBank(b); }}>
                <option value="">+ Add from the Question Bank…</option>
                {(bank.data ?? []).filter((b) => !onForm.has(b.id)).map((b) => (
                  <option key={b.id} value={b.id}>#{b.id} {b.label.slice(0, 80)} ({TYPE_LABEL[b.type]})</option>
                ))}
              </select>
              <button type="button" onClick={() => setCreating(true)}>+ New question</button>
            </div>
          )}
          {creating && (
            <QuestionEditor initial={emptyDraft()} bank={bank.data ?? []} selfId={null}
              note="The question is saved to the Question Bank and added to this form."
              onCancel={() => setCreating(false)}
              onSaved={(q) => { setCreating(false); bank.setData([...(bank.data ?? []), q]); addFromBank(q); }} />
          )}
          {error && <p className="error">{error}</p>}
          {!readOnly && (
            <div className="actions">
              <button type="button" onClick={() => navigate('/questionnaire/forms')} disabled={busy}>Close</button>
              <button className="primary" onClick={() => void save()} disabled={busy}>{busy ? 'Saving…' : 'Save form'}</button>
              {saved && <span className="ok-msg">Saved</span>}
            </div>
          )}
        </Card>
        <Card title="Preview: what the clinician fills in">
          <div className="qn-preview">
            <h3>{form.name.toUpperCase() || 'Untitled form'}</h3>
            {form.description && <p className="muted small">{form.description}</p>}
            {form.questions.map((q, i) => {
              const followUp = q.parentId && onForm.has(q.parentId);
              return (
                <div key={q.questionId} className={`qn-p${followUp ? ' qn-p-child' : ''}`}>
                  <div className="qn-p-label">{i + 1}. {q.label}{q.required && <span className="qn-star"> *</span>}</div>
                  {followUp && <div className="muted small">Asked after question #{q.parentId}</div>}
                  {q.help && <div className="muted small">{q.help}</div>}
                  <PreviewInput q={q} />
                </div>
              );
            })}
            {!form.questions.length && <p className="muted">Add questions on the left.</p>}
          </div>
        </Card>
      </div>
    </>
  );
}

function PreviewInput({ q }: { q: BankQuestion }) {
  switch (q.type) {
    case 'longtext': return <textarea rows={3} disabled />;
    case 'number': return <input type="number" disabled />;
    case 'date': return <input type="date" disabled />;
    case 'yesno': return <div className="qn-p-opts"><label><input type="radio" disabled /> Yes</label><label><input type="radio" disabled /> No</label></div>;
    case 'scale': {
      const min = q.min ?? 0;
      const max = q.max ?? 10;
      return max - min <= 10
        ? <div className="qn-scale">{Array.from({ length: max - min + 1 }, (_, n) => <span key={n}>{min + n}</span>)}</div>
        : <div className="qn-range"><span>{min}</span><input type="range" min={min} max={max} disabled /><span>{max}</span></div>;
    }
    case 'choice':
    case 'multi':
      return (
        <div className="qn-p-opts">
          {(q.options ?? []).map((o, k) => <label key={k}><input type={q.type === 'choice' ? 'radio' : 'checkbox'} disabled /> {o}</label>)}
        </div>
      );
    default: return <input disabled />;
  }
}

// ---------------------------------------------------------------- Question Bank

export function QuestionBank() {
  const { can } = useSession();
  const canEdit = can('orders.write');
  const bank = useApi<BankQuestion[]>('/form-questions');
  const [q, setQ] = useState('');
  const [type, setType] = useState('');
  const [editing, setEditing] = useState<BankQuestion | 'new' | null>(null);
  const all = bank.data ?? [];
  const rows = useMemo(() => all.filter((b) => (!type || b.type === type)
    && (!q.trim() || `${b.id} ${b.label} ${(b.options ?? []).join(' ')}`.toLowerCase().includes(q.trim().toLowerCase()))), [all, q, type]);

  function saved(x: BankQuestion) {
    const old = all.find((b) => b.id === x.id);
    bank.setData(old ? all.map((b) => (b.id === x.id ? { ...x, usedIn: old.usedIn } : b)) : [...all, { ...x, usedIn: [] }]);
    setEditing(null);
  }

  return (
    <>
      <h1 className="page-title">Questionnaire <small>Question Bank</small></h1>
      <Crumbs here="Question Bank" />
      <div className="toolbar">
        {canEdit && <button className="primary" disabled={editing !== null} onClick={() => setEditing('new')}>Create Question</button>}
        <input className="qn-search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search questions and options" />
        <select value={type} onChange={(e) => setType(e.target.value)}>
          <option value="">All types</option>
          {TYPES.map((t) => <option key={t} value={t}>{TYPE_LABEL[t]}</option>)}
        </select>
        <span className="muted small">{rows.length} questions</span>
      </div>
      {editing && (
        <Card>
          <QuestionEditor key={editing === 'new' ? 'new' : editing.id} bank={all}
            initial={editing === 'new' ? emptyDraft() : toDraft(editing)} selfId={editing === 'new' ? null : editing.id}
            note={editing !== 'new' && editing.usedIn?.length ? `Used on ${editing.usedIn.length} form(s): a change shows on all of them.` : undefined}
            onCancel={() => setEditing(null)} onSaved={saved} />
        </Card>
      )}
      <Status {...bank} />
      {bank.data && (
        <table className="grid qn-table">
          <thead><tr><th>Question #</th><th>Type</th><th>Question</th><th>Parent #</th><th>Used in</th>{canEdit && <th>Actions</th>}</tr></thead>
          <tbody>
            {rows.map((b) => (
              <tr key={b.id}>
                <td className="qn-no">{b.id}</td>
                <td className="nowrap">{TYPE_LABEL[b.type]}{b.type === 'scale' && <div className="muted small">{b.min}–{b.max}</div>}</td>
                <td>
                  {b.label}
                  {b.options && <div className="muted small">{b.options.join(' · ')}</div>}
                  {b.help && <div className="muted small"><i>{b.help}</i></div>}
                </td>
                <td>{b.parentId ?? ''}</td>
                <td className="small">
                  {b.usedIn?.length
                    ? b.usedIn.map((f, k) => <span key={f.id}>{k > 0 && ', '}<Link to={`/questionnaire/forms/${f.id}`}>{f.name}</Link></span>)
                    : <span className="muted">Not on a form</span>}
                </td>
                {canEdit && (
                  <td className="qn-actions">
                    <button type="button" className="qn-edit" title="Edit" disabled={editing !== null} onClick={() => setEditing(b)}>✎</button>
                  </td>
                )}
              </tr>
            ))}
            {!rows.length && <tr><td colSpan={canEdit ? 6 : 5} className="po-none">No questions found.</td></tr>}
          </tbody>
        </table>
      )}
    </>
  );
}
