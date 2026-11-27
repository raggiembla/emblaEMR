// Questionnaire → Form Bank and Question Bank (Nymbl mock-up "Nymbl Forms" / "Nymbl Questions", 27.11.2026).
// Questions live in the Question Bank with their own numbers; a follow-up question names its parent (Nymbl's Parent #).
// A form is an ordered list of question numbers, each required or not, so the same question on several forms can be
// compared across them. Forms are shared by the clinics in the region, like Nymbl's company-wide forms. Deleting a
// form keeps its row (numbers are never reused, as in Nymbl where they have gaps). Nothing goes to Business Central.
// View: patients.read; create and edit forms and questions: orders.write (CPO).
import { audit } from './audit.js';
import { requirePermission } from './auth.js';
import { FORM_QUESTION_TYPES } from './schema.js';

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const text = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '') || null;
const int = (v, fallback) => (v === undefined || v === null || v === '' ? fallback : Number(v));

export function registerFormRoutes(app, db) {
  const route = (handler) => (req, res) => {
    try {
      res.status(req.method === 'POST' && !req.params.id ? 201 : 200).json(handler(req, res));
    } catch (e) {
      if (!(e instanceof HttpError)) console.error(e);
      res.status(e.status ?? 500).json({ error: e.message });
    }
  };
  const who = (req) => req.user.name ?? req.user.email;

  // ---- Question Bank ----
  const questionJson = (r) => ({
    id: r.id, type: r.type, label: r.label, options: r.options ? JSON.parse(r.options) : null, help: r.help,
    min: r.min_value, max: r.max_value, parentId: r.parent_id, updatedAt: r.updated_at,
  });
  const loadQuestion = (id) => {
    const r = db.prepare('SELECT * FROM questionnaire_questions WHERE id = ?').get(id);
    if (!r) throw new HttpError(404, `Question ${id} not found`);
    return r;
  };
  const activeForms = () => db.prepare('SELECT id, name, questions FROM questionnaire_forms WHERE deleted_at IS NULL ORDER BY id').all()
    .map((f) => ({ id: f.id, name: f.name, refs: JSON.parse(f.questions) }));

  function questionFields(b, selfId) {
    const label = text(b.label, 300);
    if (!label) throw new HttpError(400, 'The question needs a text');
    if (!FORM_QUESTION_TYPES.includes(b.type)) throw new HttpError(400, `Type must be one of ${FORM_QUESTION_TYPES.join(', ')}`);
    let options = null;
    if (b.type === 'choice' || b.type === 'multi') {
      options = [...new Set((Array.isArray(b.options) ? b.options : []).map((o) => text(o, 100)).filter(Boolean))];
      if (options.length < 2) throw new HttpError(400, 'A selection question needs at least two options');
    }
    let min = null;
    let max = null;
    if (b.type === 'scale') {
      min = int(b.min, 0);
      max = int(b.max, 10);
      if (!Number.isInteger(min) || !Number.isInteger(max) || min >= max || min < -1000 || max > 1000) {
        throw new HttpError(400, 'A scale needs whole numbers, from lower to higher (e.g. 1 to 100)');
      }
    }
    const parentId = b.parentId ? Number(b.parentId) : null;
    if (parentId) {
      if (parentId === selfId) throw new HttpError(400, 'A question cannot be its own parent');
      const parent = loadQuestion(parentId);
      if (selfId && parent.parent_id === selfId) throw new HttpError(400, `Question ${parentId} is already a follow-up of this question`);
    }
    return { type: b.type, label, options: options ? JSON.stringify(options) : null, help: text(b.help, 300), min_value: min, max_value: max, parent_id: parentId };
  }

  app.get('/api/form-questions', requirePermission('patients.read'), route(() => {
    const forms = activeForms();
    return db.prepare('SELECT * FROM questionnaire_questions ORDER BY id').all().map((r) => ({
      ...questionJson(r),
      usedIn: forms.filter((f) => f.refs.some((x) => x.questionId === r.id)).map((f) => ({ id: f.id, name: f.name })),
    }));
  }));

  app.post('/api/form-questions', requirePermission('orders.write'), route((req, res) => {
    const f = questionFields(req.body ?? {}, null);
    const ts = new Date().toISOString();
    const r = db.prepare(
      `INSERT INTO questionnaire_questions (type, label, options, help, min_value, max_value, parent_id, created_at, updated_at, updated_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(f.type, f.label, f.options, f.help, f.min_value, f.max_value, f.parent_id, ts, ts, who(req));
    audit(res, { resourceType: 'QuestionnaireQuestion', action: 'create', resourceId: String(r.lastInsertRowid) });
    return questionJson(loadQuestion(r.lastInsertRowid));
  }));

  // A change applies to every form that uses the question (that is the point of a bank).
  app.post('/api/form-questions/:id', requirePermission('orders.write'), route((req, res) => {
    const current = loadQuestion(Number(req.params.id));
    const f = questionFields({ ...questionJson(current), ...req.body }, current.id);
    db.prepare(
      `UPDATE questionnaire_questions SET type = ?, label = ?, options = ?, help = ?, min_value = ?, max_value = ?, parent_id = ?,
       updated_at = ?, updated_by = ? WHERE id = ?`,
    ).run(f.type, f.label, f.options, f.help, f.min_value, f.max_value, f.parent_id, new Date().toISOString(), who(req), current.id);
    audit(res, { resourceType: 'QuestionnaireQuestion', action: 'update', resourceId: String(current.id) });
    return questionJson(loadQuestion(current.id));
  }));

  // ---- Form Bank ----
  const formJson = (r, full) => {
    const refs = JSON.parse(r.questions);
    return {
      id: r.id, name: r.name, description: r.description, questionCount: refs.length, updatedAt: r.updated_at, updatedBy: r.updated_by,
      ...(full && {
        questions: refs.map((x) => {
          const q = db.prepare('SELECT * FROM questionnaire_questions WHERE id = ?').get(x.questionId);
          return q ? { ...questionJson(q), questionId: q.id, required: !!x.required } : null;
        }).filter(Boolean),
      }),
    };
  };
  const loadForm = (id) => {
    const r = db.prepare('SELECT * FROM questionnaire_forms WHERE id = ? AND deleted_at IS NULL').get(id);
    if (!r) throw new HttpError(404, 'Form not found');
    return r;
  };
  function formFields(b) {
    const name = text(b.name, 80);
    if (!name) throw new HttpError(400, 'The form needs a name');
    const list = Array.isArray(b.questions) ? b.questions : [];
    if (list.length > 100) throw new HttpError(400, 'A form can have at most 100 questions');
    const seen = new Set();
    const refs = list.map((x, i) => {
      const id = Number(x?.questionId);
      if (!Number.isInteger(id) || !db.prepare('SELECT 1 FROM questionnaire_questions WHERE id = ?').get(id)) {
        throw new HttpError(400, `Line ${i + 1}: question ${x?.questionId ?? '?'} is not in the Question Bank`);
      }
      if (seen.has(id)) throw new HttpError(400, `Question ${id} is on the form twice`);
      seen.add(id);
      return { questionId: id, required: !!x.required };
    });
    return { name: name.toUpperCase(), description: text(b.description, 500), questions: JSON.stringify(refs) };
  }
  const nameTaken = (name, id) =>
    db.prepare('SELECT 1 FROM questionnaire_forms WHERE name = ? AND deleted_at IS NULL AND id != ?').get(name, id ?? -1);

  app.get('/api/forms', requirePermission('patients.read'), route(() =>
    db.prepare('SELECT * FROM questionnaire_forms WHERE deleted_at IS NULL ORDER BY id').all().map((r) => formJson(r, false))));

  app.get('/api/forms/:id', requirePermission('patients.read'), route((req) => formJson(loadForm(Number(req.params.id)), true)));

  app.post('/api/forms', requirePermission('orders.write'), route((req, res) => {
    const f = formFields(req.body ?? {});
    if (nameTaken(f.name)) throw new HttpError(409, `A form named ${f.name} already exists`);
    const ts = new Date().toISOString();
    const r = db.prepare(
      'INSERT INTO questionnaire_forms (name, description, questions, created_at, created_by, updated_at, updated_by) VALUES (?, ?, ?, ?, ?, ?, ?)',
    ).run(f.name, f.description, f.questions, ts, who(req), ts, who(req));
    audit(res, { resourceType: 'QuestionnaireForm', action: 'create', resourceId: String(r.lastInsertRowid) });
    return formJson(loadForm(r.lastInsertRowid), true);
  }));

  app.post('/api/forms/:id', requirePermission('orders.write'), route((req, res) => {
    const current = loadForm(Number(req.params.id));
    const f = formFields(req.body ?? {});
    if (nameTaken(f.name, current.id)) throw new HttpError(409, `A form named ${f.name} already exists`);
    db.prepare('UPDATE questionnaire_forms SET name = ?, description = ?, questions = ?, updated_at = ?, updated_by = ? WHERE id = ?')
      .run(f.name, f.description, f.questions, new Date().toISOString(), who(req), current.id);
    audit(res, { resourceType: 'QuestionnaireForm', action: 'update', resourceId: String(current.id) });
    return formJson(loadForm(current.id), true);
  }));

  app.delete('/api/forms/:id', requirePermission('orders.write'), route((req, res) => {
    const current = loadForm(Number(req.params.id));
    db.prepare('UPDATE questionnaire_forms SET deleted_at = ?, updated_by = ? WHERE id = ?').run(new Date().toISOString(), who(req), current.id);
    audit(res, { resourceType: 'QuestionnaireForm', action: 'delete', resourceId: String(current.id) });
    return { deleted: current.id };
  }));
}
