// Tables the app owns. Synthea tables come from import.js and are read-only to the app.
// Every region has its own database with these tables. Rows that belong to a clinic carry its tenant id.

export const ORDER_TYPES = ['prosthesis', 'orthosis'];

// Order workflow, in order. "cancelled" can be reached from any open status.
export const ORDER_STATUSES = ['referral', 'evaluation', 'measurement', 'fabrication', 'fitting', 'delivered'];
export const CLOSED_STATUSES = ['delivered', 'cancelled'];

export function migrate(db) {
  db.exec(`
    -- Cache of the Business Central item list (Get Items API), refreshed by integration.js.
    CREATE TABLE IF NOT EXISTS catalog_items (
      item_no    TEXT PRIMARY KEY,
      name       TEXT NOT NULL,
      category   TEXT NOT NULL,
      order_type TEXT NOT NULL CHECK (order_type IN ('prosthesis', 'orthosis')),
      hcpcs      TEXT,
      unit_price REAL NOT NULL,
      inventory  INTEGER,
      tracking   TEXT
    );
    CREATE TABLE IF NOT EXISTS orders (
      id             TEXT PRIMARY KEY,
      order_no       TEXT NOT NULL UNIQUE,
      tenant_id      TEXT NOT NULL,
      patient_id     TEXT NOT NULL,
      order_type     TEXT NOT NULL,
      side           TEXT,
      diagnosis_code TEXT,
      diagnosis      TEXT,
      practitioner   TEXT,
      notes          TEXT,
      status         TEXT NOT NULL,
      created_at     TEXT NOT NULL,
      updated_at     TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_orders_patient ON orders(patient_id);
    CREATE INDEX IF NOT EXISTS idx_orders_tenant ON orders(tenant_id, updated_at);
    CREATE TABLE IF NOT EXISTS order_items (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      order_id   TEXT NOT NULL REFERENCES orders(id),
      item_no    TEXT NOT NULL REFERENCES catalog_items(item_no),
      qty        INTEGER NOT NULL CHECK (qty > 0),
      unit_price REAL NOT NULL
    );
    -- UC-04 Deliver device: the serial number of each delivered unit of a serial-tracked item, recorded by the CPO.
    CREATE TABLE IF NOT EXISTS order_item_serials (
      order_item_id INTEGER NOT NULL REFERENCES order_items(id),
      unit          INTEGER NOT NULL,
      serial_no     TEXT NOT NULL,
      recorded_at   TEXT NOT NULL,
      recorded_by   TEXT,
      PRIMARY KEY (order_item_id, unit)
    );
    CREATE TABLE IF NOT EXISTS order_measurements (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      order_id    TEXT NOT NULL REFERENCES orders(id),
      name        TEXT NOT NULL,
      value       TEXT NOT NULL,
      unit        TEXT,
      measured_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS order_events (
      id       INTEGER PRIMARY KEY AUTOINCREMENT,
      order_id TEXT NOT NULL REFERENCES orders(id),
      at       TEXT NOT NULL,
      type     TEXT NOT NULL,
      status   TEXT,
      note     TEXT,
      actor    TEXT
    );
    -- Transactional outbox: messages to Business Central, written in the same transaction as the order change.
    CREATE TABLE IF NOT EXISTS integration_outbox (
      id              INTEGER PRIMARY KEY AUTOINCREMENT,
      order_id        TEXT NOT NULL REFERENCES orders(id),
      kind            TEXT NOT NULL,
      payload         TEXT NOT NULL,
      status          TEXT NOT NULL CHECK (status IN ('pending', 'sent', 'failed')),
      attempts        INTEGER NOT NULL,
      next_attempt_at TEXT NOT NULL,
      last_error      TEXT,
      result          TEXT,
      created_at      TEXT NOT NULL,
      sent_at         TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_outbox_due ON integration_outbox(status, next_attempt_at);
    -- Which BC record a local record became: patient → customer no., order → job no.
    CREATE TABLE IF NOT EXISTS bc_links (
      entity    TEXT NOT NULL,
      local_id  TEXT NOT NULL,
      bc_no     TEXT NOT NULL,
      linked_at TEXT NOT NULL,
      PRIMARY KEY (entity, local_id)
    );
    -- PHI audit log (see audit.js). Append-only: the triggers below refuse changes and deletes.
    CREATE TABLE IF NOT EXISTS audit_log (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      at            TEXT NOT NULL,
      tenant_id     TEXT NOT NULL,
      user_id       TEXT NOT NULL,
      user_email    TEXT NOT NULL,
      roles         TEXT NOT NULL,
      action        TEXT NOT NULL,
      resource_type TEXT NOT NULL,
      resource_id   TEXT,
      patient_id    TEXT,
      method        TEXT NOT NULL,
      path          TEXT NOT NULL,
      status        INTEGER NOT NULL,
      outcome       TEXT NOT NULL,
      ip            TEXT,
      request_id    TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_audit_tenant ON audit_log(tenant_id, id);
    CREATE INDEX IF NOT EXISTS idx_audit_patient ON audit_log(patient_id);
    CREATE TRIGGER IF NOT EXISTS audit_log_no_update BEFORE UPDATE ON audit_log
      BEGIN SELECT RAISE(ABORT, 'audit_log is append-only'); END;
    CREATE TRIGGER IF NOT EXISTS audit_log_no_delete BEFORE DELETE ON audit_log
      BEGIN SELECT RAISE(ABORT, 'audit_log is append-only'); END;
  `);

  // Columns added in phase 3 to databases created before it.
  const columns = db.prepare('PRAGMA table_info(catalog_items)').all().map((c) => c.name);
  if (!columns.includes('inventory')) db.exec('ALTER TABLE catalog_items ADD COLUMN inventory INTEGER');
  if (!columns.includes('tracking')) db.exec('ALTER TABLE catalog_items ADD COLUMN tracking TEXT');

  // UC-05 purchasing fields on the BC item list.
  for (const col of ['vendor TEXT', 'vendor_phone TEXT', 'manufacturer TEXT', 'unit_cost REAL']) {
    if (!columns.includes(col.split(' ')[0])) db.exec(`ALTER TABLE catalog_items ADD COLUMN ${col}`);
  }
  // 3.12.2026: billing codes on the prescription. kind 'hcpcs' = a reimbursement code from BC's GetItems (billed to the
  // payer, no stock: the device itself comes through purchasing and scanning); 'item' = a finished good from stock.
  if (!columns.includes('kind')) db.exec("ALTER TABLE catalog_items ADD COLUMN kind TEXT NOT NULL DEFAULT 'item'");

  migratePatientDetails(db);
  migrateLmn(db);
  migratePurchasing(db);
  migrateAppointments(db);
  migrateClaims(db);
  migrateCrm(db);
  migrateMaintenance(db);
  migrateForms(db);
  migrateHcpcs(db);
}

// HCPCS Tree (Nymbl mock-up, 30.11.2026): folders and HCPCS codes. The codes and their long descriptions are CMS's
// public HCPCS Level II codes; the folder layout follows the Nymbl screenshots (device type or amputation level, then
// component). A folder is [name, children]; a code is 'L1907 DESCRIPTION'.
function migrateHcpcs(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS hcpcs_tree (
      id INTEGER PRIMARY KEY AUTOINCREMENT, parent_id INTEGER, kind TEXT NOT NULL, name TEXT, code TEXT, description TEXT,
      sort INTEGER NOT NULL DEFAULT 0, updated_at TEXT NOT NULL, updated_by TEXT
    );
  `);
  if (db.prepare('SELECT COUNT(*) AS n FROM hcpcs_tree').get().n) return;
  const feet = ['FEET/ANKLES', [
    'L5980 ALL LOWER EXTREMITY PROSTHESES, FLEX FOOT SYSTEM',
    'L5981 ALL LOWER EXTREMITY PROSTHESES, FLEX-WALK SYSTEM OR EQUAL',
  ]];
  const endoKnee = ['KNEES (ENDOSKELETAL)', [
    'L5856 ADDITION TO LOWER EXTREMITY PROSTHESIS, ENDOSKELETAL KNEE-SHIN SYSTEM, MICROPROCESSOR CONTROL FEATURE, SWING AND STANCE PHASE, INCLUDES ELECTRONIC SENSOR(S), ANY TYPE',
  ]];
  const tree = [
    ['AFO', [
      ['Plastic', [
        'L1907 AFO, SUPRAMALLEOLAR WITH STRAPS, WITH OR WITHOUT INTERFACE/PADS, CUSTOM FABRICATED',
        'L1930 ANKLE FOOT ORTHOSIS, PLASTIC OR OTHER MATERIAL, PREFABRICATED, INCLUDES FITTING AND ADJUSTMENT',
        'L1932 AFO, RIGID ANTERIOR TIBIAL SECTION, TOTAL CARBON FIBER OR EQUAL MATERIAL, PREFABRICATED, INCLUDES FITTING AND ADJUSTMENT',
        'L1940 ANKLE FOOT ORTHOSIS, PLASTIC OR OTHER MATERIAL, CUSTOM-FABRICATED',
        'L1945 ANKLE FOOT ORTHOSIS, PLASTIC, RIGID ANTERIOR TIBIAL SECTION (FLOOR REACTION), CUSTOM-FABRICATED',
        'L1950 ANKLE FOOT ORTHOSIS, SPIRAL, (INSTITUTE OF REHABILITATIVE MEDICINE TYPE), PLASTIC, CUSTOM-FABRICATED',
        'L1951 ANKLE FOOT ORTHOSIS, SPIRAL, (INSTITUTE OF REHABILITATIVE MEDICINE TYPE), PLASTIC OR OTHER MATERIAL, PREFABRICATED, INCLUDES FITTING AND ADJUSTMENT',
        'L1960 ANKLE FOOT ORTHOSIS, POSTERIOR SOLID ANKLE, PLASTIC, CUSTOM-FABRICATED',
        'L1970 ANKLE FOOT ORTHOSIS, PLASTIC WITH ANKLE JOINT, CUSTOM-FABRICATED',
        'L1971 ANKLE FOOT ORTHOSIS, PLASTIC OR OTHER MATERIAL WITH ANKLE JOINT, PREFABRICATED, INCLUDES FITTING AND ADJUSTMENT',
      ]],
      ['Metal', [
        'L1980 ANKLE FOOT ORTHOSIS, SINGLE UPRIGHT FREE PLANTAR DORSIFLEXION, SOLID STIRRUP, CALF BAND/CUFF (SINGLE BAR \'BK\' ORTHOSIS), CUSTOM-FABRICATED',
        'L1990 ANKLE FOOT ORTHOSIS, DOUBLE UPRIGHT FREE PLANTAR DORSIFLEXION, SOLID STIRRUP, CALF BAND/CUFF (DOUBLE BAR \'BK\' ORTHOSIS), CUSTOM-FABRICATED',
      ]],
      ['Ankle Gauntlets / Prefab', [
        'L1902 ANKLE ORTHOSIS, ANKLE GAUNTLET OR SIMILAR, WITH OR WITHOUT JOINTS, PREFABRICATED, OFF-THE-SHELF',
        'L1906 ANKLE FOOT ORTHOSIS, MULTILIGAMENTOUS ANKLE SUPPORT, PREFABRICATED, OFF-THE-SHELF',
      ]],
    ]],
    ['KAFO', [
      'L2000 KNEE ANKLE FOOT ORTHOSIS, SINGLE UPRIGHT, FREE KNEE, FREE ANKLE, SOLID STIRRUP, THIGH AND CALF BANDS/CUFFS (SINGLE BAR \'AK\' ORTHOSIS), CUSTOM-FABRICATED',
      'L2036 KNEE ANKLE FOOT ORTHOSIS, FULL PLASTIC, DOUBLE UPRIGHT, WITH OR WITHOUT FREE MOTION KNEE, WITH OR WITHOUT FREE MOTION ANKLE, CUSTOM-FABRICATED',
    ]],
    ['BELOW KNEE', [
      ['BASE CODES', ['L5301 BELOW KNEE, MOLDED SOCKET, SHIN, SACH FOOT, ENDOSKELETAL SYSTEM']],
      ['INSERTS', ['L5673 ADDITION TO LOWER EXTREMITY, BELOW KNEE/ABOVE KNEE, CUSTOM FABRICATED FROM EXISTING MOLD OR PREFABRICATED, SOCKET INSERT, SILICONE GEL, ELASTOMERIC OR EQUAL, FOR USE WITH LOCKING MECHANISM']],
      feet,
    ]],
    ['KNEE DISARTICULATION', [
      ['BASE CODES', [
        'L5150 KNEE DISARTICULATION (OR THROUGH KNEE), MOLDED SOCKET, EXTERNAL KNEE JOINTS, SHIN, SACH FOOT',
        'L5160 KNEE DISARTICULATION (OR THROUGH KNEE), MOLDED SOCKET, BENT KNEE CONFIGURATION, EXTERNAL KNEE JOINTS, SHIN, SACH FOOT',
      ]],
      ['KNEES (EXOSKELETAL)', [
        'L5710 ADDITION, EXOSKELETAL KNEE-SHIN SYSTEM, SINGLE AXIS, MANUAL LOCK',
        'L5711 ADDITIONS EXOSKELETAL KNEE-SHIN SYSTEM, SINGLE AXIS, MANUAL LOCK, ULTRA-LIGHT MATERIAL',
        'L5712 ADDITION, EXOSKELETAL KNEE-SHIN SYSTEM, SINGLE AXIS, FRICTION SWING AND STANCE PHASE CONTROL (SAFETY KNEE)',
        'L5714 ADDITION, EXOSKELETAL KNEE-SHIN SYSTEM, SINGLE AXIS, VARIABLE FRICTION SWING PHASE CONTROL',
        'L5716 ADDITION, EXOSKELETAL KNEE-SHIN SYSTEM, POLYCENTRIC, MECHANICAL STANCE PHASE LOCK',
        'L5718 ADDITION, EXOSKELETAL KNEE-SHIN SYSTEM, POLYCENTRIC, FRICTION SWING AND STANCE PHASE CONTROL',
        'L5722 ADDITION, EXOSKELETAL KNEE-SHIN SYSTEM, SINGLE AXIS, PNEUMATIC SWING, FRICTION STANCE PHASE CONTROL',
        'L5724 ADDITION, EXOSKELETAL KNEE-SHIN SYSTEM, SINGLE AXIS, FLUID SWING PHASE CONTROL',
        'L5726 ADDITION, EXOSKELETAL KNEE-SHIN SYSTEM, SINGLE AXIS, EXTERNAL JOINTS FLUID SWING PHASE CONTROL',
        'L5728 ADDITION, EXOSKELETAL KNEE-SHIN SYSTEM, SINGLE AXIS, FLUID SWING AND STANCE PHASE CONTROL',
        'L5780 ADDITION, EXOSKELETAL KNEE-SHIN SYSTEM, SINGLE AXIS, PNEUMATIC/HYDRA PNEUMATIC SWING PHASE CONTROL',
      ]],
      endoKnee,
      feet,
    ]],
    ['ABOVE KNEE', [
      ['BASE CODES', ['L5321 ABOVE KNEE, OPEN END, SACH FOOT, ENDOSKELETAL, SINGLE AXIS KNEE']],
      ['INSERTS', ['L5673 ADDITION TO LOWER EXTREMITY, BELOW KNEE/ABOVE KNEE, CUSTOM FABRICATED FROM EXISTING MOLD OR PREFABRICATED, SOCKET INSERT, SILICONE GEL, ELASTOMERIC OR EQUAL, FOR USE WITH LOCKING MECHANISM']],
      endoKnee,
      feet,
    ]],
    ['SPINAL', [
      ['TLSO / SCOLIOSIS', [
        'L1200 THORACIC-LUMBAR-SACRAL ORTHOSIS (TLSO), INCLUSIVE OF FURNISHING INITIAL ORTHOSIS ONLY',
        'L1300 OTHER SCOLIOSIS PROCEDURE, BODY JACKET MOLDED TO PATIENT MODEL',
      ]],
      ['LSO', ['L0650 LUMBAR-SACRAL ORTHOSIS, SAGITTAL-CORONAL CONTROL, RIGID ANTERIOR AND POSTERIOR FRAME/PANEL(S), PREFABRICATED, OFF-THE-SHELF']],
    ]],
    ['FOOT ORTHOSES', ['L3000 FOOT INSERT, REMOVABLE, MOLDED TO PATIENT MODEL, \'UCB\' TYPE, BERKELEY SHELL, EACH']],
    ['UPPER EXTREMITY', [
      ['TERMINAL DEVICES', ['L6880 ELECTRIC POSITIONAL HAND, INDEPENDENTLY ARTICULATING DIGITS, ANY GRASP PATTERN OR COMBINATION OF GRASP PATTERNS, INCLUDES MOTOR(S)']],
    ]],
    ['LABOR', [
      'L4205 REPAIR OF ORTHOTIC DEVICE, LABOR COMPONENT, PER 15 MINUTES',
      'L7520 REPAIR PROSTHETIC DEVICE, LABOR COMPONENT, PER 15 MINUTES',
    ]],
  ];
  const ts = new Date().toISOString();
  const add = db.prepare("INSERT INTO hcpcs_tree (parent_id, kind, name, code, description, sort, updated_at, updated_by) VALUES (?, ?, ?, ?, ?, ?, ?, 'seed')");
  const walk = (parentId, entries) => entries.forEach((e, i) => {
    if (Array.isArray(e)) {
      const id = Number(add.run(parentId, 'folder', e[0], null, null, i, ts).lastInsertRowid);
      walk(id, e[1]);
    } else {
      const at = e.indexOf(' ');
      add.run(parentId, 'code', null, e.slice(0, at), e.slice(at + 1), i, ts);
    }
  });
  walk(null, tree);
}

// Questionnaire (Nymbl mock-up "Nymbl Forms" + "Nymbl Questions", 27.11.2026). Questions live in a Question Bank with
// their own numbers (a follow-up question names its parent); a form is an ordered list of question numbers, each
// required or not. The same question on several forms can be compared across them. Soft delete keeps form numbers
// from being reused.
export const FORM_QUESTION_TYPES = ['text', 'longtext', 'number', 'yesno', 'choice', 'multi', 'scale', 'date'];

function migrateForms(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS questionnaire_questions (
      id INTEGER PRIMARY KEY AUTOINCREMENT, type TEXT NOT NULL, label TEXT NOT NULL, options TEXT, help TEXT,
      min_value INTEGER, max_value INTEGER, parent_id INTEGER, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, updated_by TEXT
    );
    CREATE TABLE IF NOT EXISTS questionnaire_forms (
      id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, description TEXT, questions TEXT NOT NULL,
      created_at TEXT NOT NULL, created_by TEXT, updated_at TEXT NOT NULL, updated_by TEXT, deleted_at TEXT
    );
  `);
  if (db.prepare('SELECT COUNT(*) AS n FROM questionnaire_forms').get().n) return;
  const yn = (label, required = false, extra = {}) => ({ label, type: 'yesno', required, ...extra });
  const q = (label, type, extra = {}) => ({ label, type, ...extra });
  const pct = (label) => q(label, 'scale', { min: 1, max: 100, help: '1 = bad, 100 = excellent' });
  const forms = [
    ['PROSTHETIC EVALUATION', 'Initial evaluation for a lower-limb prosthesis.', [
      q('Amputation level', 'choice', { required: true, options: ['Transtibial', 'Transfemoral', 'Knee disarticulation', 'Partial foot', 'Hip disarticulation'] }),
      q('Side', 'choice', { required: true, options: ['Left', 'Right', 'Bilateral'] }),
      q('Date of amputation', 'date'),
      q('Functional level (K-level)', 'choice', { required: true, options: ['K0', 'K1', 'K2', 'K3', 'K4'], help: 'Medicare functional classification level' }),
      q('Residual limb length (cm)', 'number'),
      yn('Skin intact, no open wounds', true),
      q('Pain today (0–10)', 'scale'),
      q('Goals for the prosthesis', 'longtext'),
    ]],
    ['ORTHOTIC EVALUATION', 'Evaluation for an orthosis (AFO, KAFO, spinal).', [
      q('Orthosis type', 'choice', { required: true, options: ['AFO', 'KAFO', 'KO', 'TLSO', 'Cranial', 'Upper extremity'] }),
      q('Diagnosis notes', 'longtext'),
      q('Range of motion limitations', 'multi', { options: ['Dorsiflexion', 'Plantarflexion', 'Inversion', 'Eversion', 'Knee extension'] }),
      yn('Sensation intact'),
      q('Pain today (0–10)', 'scale'),
    ]],
    ['PHYSICIAN NOTE REVIEW', 'Checks the physician notes before billing.', [
      yn('Physician notes on file', true),
      yn('Notes support medical necessity', true),
      yn('Signed and dated by the physician', true),
      q('Date of the notes', 'date', { required: true }),
      q('Missing items', 'longtext'),
    ]],
    ['PAIN ASSESSMENT', 'Pain at rest and in use, at each visit.', [
      q('Pain at rest (0–10)', 'scale', { required: true }),
      q('Pain when walking or using the device (0–10)', 'scale', { required: true }),
      q('Where is the pain?', 'text'),
      q('Pain type', 'multi', { options: ['Phantom', 'Residual limb', 'Pressure', 'Skin', 'Joint'] }),
    ]],
    ['PROSTHESIS OUTCOME SURVEY', 'Follow-up survey 3 months after delivery.', [
      pct('Overall, how satisfied are you with your prosthesis?'),
      pct('How well does the socket fit?'),
      pct('How comfortable is standing with the prosthesis?'),
      q('Hours of use per day', 'number'),
      yn('Are you receiving physical therapy?', false, { key: 'pt' }),
      q('How many sessions per week?', 'number', { parentKey: 'pt' }),
      q('Any problems with the device right now?', 'longtext'),
    ]],
    ['PATIENT SATISFACTION', 'Short survey after delivery.', [
      q('How satisfied are you with your device? (0–10)', 'scale', { required: true }),
      yn('Were you shown how to put on and care for the device?'),
      q('Hours of use per day', 'number'),
      q('Anything we could do better?', 'longtext'),
    ]],
    ['DELIVERY CHECKLIST', 'Done by the CPO at delivery.', [
      yn('Fit checked standing and sitting', true),
      yn('Skin checked after 15 minutes of wear', true),
      yn('Care and wear instructions given', true),
      yn('Warranty explained', true),
      q('Follow-up visit in (weeks)', 'number'),
    ]],
  ];
  const ts = new Date().toISOString();
  const addQ = db.prepare(
    `INSERT INTO questionnaire_questions (type, label, options, help, min_value, max_value, parent_id, created_at, updated_at, updated_by)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'seed')`,
  );
  const addForm = db.prepare(
    "INSERT INTO questionnaire_forms (name, description, questions, created_at, created_by, updated_at, updated_by) VALUES (?, ?, ?, ?, 'seed', ?, 'seed')",
  );
  const bank = new Map(); // label|type -> question number: a question used on several forms is one bank question
  const byKey = new Map();
  for (const [name, description, questions] of forms) {
    const refs = questions.map((x) => {
      const k = `${x.label.toLowerCase()}|${x.type}`;
      if (!bank.has(k)) {
        const scale = x.type === 'scale';
        const r = addQ.run(x.type, x.label, x.options ? JSON.stringify(x.options) : null, x.help ?? null,
          scale ? (x.min ?? 0) : null, scale ? (x.max ?? 10) : null, x.parentKey ? byKey.get(x.parentKey) ?? null : null, ts, ts);
        bank.set(k, Number(r.lastInsertRowid));
      }
      if (x.key) byKey.set(x.key, bank.get(k));
      return { questionId: bank.get(k), required: !!x.required };
    });
    addForm.run(name, description, JSON.stringify(refs), ts, ts);
  }
}

// Maintenance lists (Nymbl mock-up: Maintenance → Billing → AR Adjustments, Claim Statuses, ...), 25.11.2026.
// One table for every list: a name, the list's own fields as JSON, active. Every change goes to the history table.
function migrateMaintenance(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS master_data (
      id INTEGER PRIMARY KEY AUTOINCREMENT, list TEXT NOT NULL, name TEXT NOT NULL, fields TEXT NOT NULL,
      active INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
      UNIQUE (list, name)
    );
    CREATE TABLE IF NOT EXISTS master_data_history (
      id INTEGER PRIMARY KEY AUTOINCREMENT, record_id INTEGER NOT NULL, list TEXT NOT NULL, at TEXT NOT NULL,
      actor TEXT NOT NULL, action TEXT NOT NULL, changes TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_mdh_record ON master_data_history(record_id);
  `);
  if (db.prepare('SELECT COUNT(*) AS n FROM master_data').get().n) return;
  const ts = new Date().toISOString();
  const add = db.prepare('INSERT INTO master_data (list, name, fields, active, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)');
  const hist = db.prepare("INSERT INTO master_data_history (record_id, list, at, actor, action, changes) VALUES (?, ?, ?, 'seed', 'create', ?)");
  const seed = (list, name, fields, active = 1) => {
    const r = add.run(list, name, JSON.stringify(fields), active, ts, ts);
    hist.run(r.lastInsertRowid, list, ts, JSON.stringify({ name, ...fields, active: !!active }));
  };
  // AR adjustments: G/L account numbers are Business Central's; &b& = branch, &dt& = device type code.
  for (const [name, operation, depositCalc, glAccount, active] of [
    ['Billing Error', 'Subtract', false, '4910-&b&'], ['Collections', 'Subtract', false, '4920-&b&'],
    ['Collections Recovered', 'Add', true, '4920-&b&'], ['Discount', 'Subtract', false, '4930-&b&-&dt&'],
    ['Financial Hardship', 'Subtract', false, '4940-&b&'], ['Humanitarian', 'Subtract', false, '4945-&b&'],
    ['Insurance Overpayment Received', 'Add', true, '2150-&b&'], ['Insurance Overpayment Returned', 'Subtract', true, '2150-&b&'],
    ['Insurance Recoupment', 'Subtract', false, '4950-&b&'], ['Interest Received', 'Add', true, '7100-&b&'],
    ['Patient Credit Applied', 'Subtract', false, '2160-&b&'], ['Patient Credit Issued', 'Add', false, '2160-&b&'],
    ['Promotional Discount', 'Subtract', false, '4930-&b&-&dt&'], ['Refund', 'Subtract', true, '2170-&b&'],
    ['Returned Checks & Fees', 'Add', false, '1250-&b&'], ['Returned Item', 'Subtract', false, '4960-&b&-&dt&'],
    ['Small Balance Write Off', 'Subtract', false, '4970-&b&'], ['Timely Filing Write Off', 'Subtract', false, '4980-&b&', 0],
  ]) seed('ar-adjustments', name, { operation, depositCalc, glAccount }, active ?? 1);
  for (const [name, final, color] of [
    ['New Claim', false, 'Blue'], ['Submitted', false, 'Blue'], ['Pending Information', false, 'Amber'], ['Appealed', false, 'Amber'],
    ['Paid', true, 'Green'], ['Denied', true, 'Red'], ['Written Off', true, 'Grey'],
  ]) seed('claim-statuses', name, { final, color });
  for (const [name, group, description, action] of [
    ['CO-45', 'CO', 'Charge exceeds fee schedule / maximum allowable', 'Adjust (contractual)'],
    ['CO-16', 'CO', 'Claim lacks information needed for adjudication', 'Rework and resubmit'],
    ['CO-50', 'CO', 'Not deemed a medical necessity by the payer', 'Appeal with LMN'],
    ['CO-97', 'CO', 'Payment included in another service', 'Adjust'],
    ['PR-1', 'PR', 'Deductible amount', 'Patient responsibility'],
    ['PR-2', 'PR', 'Coinsurance amount', 'Patient responsibility'],
    ['PR-3', 'PR', 'Co-payment amount', 'Patient responsibility'],
    ['OA-23', 'OA', 'Impact of prior payer adjudication', 'Bill secondary payer'],
  ]) seed('era-reason-codes', name, { group, description, action });
  for (const [name, code, glSuffix] of [
    ['Prosthetic', 'PR', 'Prosthetics'], ['Orthotic', 'OR', 'Orthotics'], ['Shoes and Inserts', 'SH', 'Footwear'],
    ['Supplies', 'SU', 'Supplies'], ['Repairs', 'RE', 'Repairs and adjustments'],
  ]) seed('device-types', name, { code, glSuffix });
}

// CRM → Activity Log (Nymbl mock-up, 25.11.2026): calls, emails and visits with referral sources (physicians, therapists,
// facilities), with follow-up dates. Relationship notes; nothing goes to Business Central.
export const CRM_TYPES = ['Phone Call', 'Email', 'In Service', 'Visit', 'Lunch & Learn', 'Letter'];

function migrateCrm(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS crm_activities (
      id INTEGER PRIMARY KEY AUTOINCREMENT, tenant_id TEXT NOT NULL, type TEXT NOT NULL, activity_date TEXT NOT NULL,
      follow_up_date TEXT, facility TEXT, physician TEXT, therapist TEXT, user_name TEXT, patient_id TEXT, note TEXT,
      created_at TEXT NOT NULL, created_by TEXT, updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_crm_tenant ON crm_activities(tenant_id, activity_date);
  `);
  if (!db.prepare("SELECT 1 FROM sqlite_sequence WHERE name = 'crm_activities'").get()) {
    db.prepare("INSERT INTO sqlite_sequence (name, seq) VALUES ('crm_activities', 99)").run();
  }
  seedCrm(db);
}

/** Made-up referral activities for the Boston clinic (empty table only). Names are invented. */
function seedCrm(db) {
  if (db.prepare('SELECT COUNT(*) AS n FROM crm_activities').get().n) return;
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'patients'").get()) return;
  const patients = db.prepare(
    "SELECT p.Id FROM patients p LEFT JOIN patient_details d ON d.patient_id = p.Id WHERE p.TENANT = 'us-boston' ORDER BY d.patient_no LIMIT 5",
  ).all().map((r) => r.Id);
  if (!patients.length) return;
  const day = (n) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
  const rows = [
    ['Phone Call', -38, -34, 'Harbor View Rehab', 'Dr. Elena Ruiz', null, 'Sam Ortega', 0, 'Left VM for copy of physician notes.'],
    ['Email', -35, -33, 'Harbor View Rehab', 'Dr. Elena Ruiz', null, 'Sam Ortega', 0, 'Followed up on physician notes.'],
    ['In Service', -30, -23, 'Back Bay Orthopedics', null, 'Morgan Ellis, PT', 'Dana Whitfield', null, 'In-service on microprocessor knees for the PT team.'],
    ['Phone Call', -24, -21, 'Charles River Clinic', 'Dr. Marcus Webb', null, 'Sam Ortega', 1, 'Called and left VM.'],
    ['Visit', -20, -6, 'Back Bay Orthopedics', 'Dr. Priya Shah', null, 'Dana Whitfield', null, 'Met the new vascular surgeon; brought brochures.'],
    ['Phone Call', -14, -11, 'Harbor View Rehab', 'Dr. Elena Ruiz', 'Riley Chen, PT', 'Sam Ortega', 2, 'Will reschedule for a later time.'],
    ['Lunch & Learn', -10, 20, 'Charles River Clinic', 'Dr. Marcus Webb', 'Avery Brooks, OT', 'Dana Whitfield', null, 'Lunch & learn on scoliosis bracing; 12 attended.'],
    ['Email', -6, -3, 'Mystic Valley Hospital', 'Dr. Hannah Cole', null, 'Priya Nair', 3, 'Asked for the signed LMN for insurance.'],
    ['Phone Call', -4, 1, 'Mystic Valley Hospital', 'Dr. Hannah Cole', null, 'Sam Ortega', 3, 'Left VM for copy of physician notes.'],
    ['Letter', -2, 12, 'Back Bay Orthopedics', 'Dr. Priya Shah', null, 'Dana Whitfield', 4, 'Thank-you letter for the referral; progress update.'],
    ['Phone Call', -1, 2, 'Charles River Clinic', null, 'Morgan Ellis, PT', 'Sam Ortega', null, 'Confirmed evaluation slot for next week.'],
    ['Visit', 0, 7, 'Harbor View Rehab', 'Dr. Elena Ruiz', 'Riley Chen, PT', 'Dana Whitfield', null, 'Quarterly visit; reviewed open referrals.'],
  ];
  const ts = new Date().toISOString();
  const add = db.prepare(
    `INSERT INTO crm_activities (tenant_id, type, activity_date, follow_up_date, facility, physician, therapist, user_name, patient_id, note,
                                 created_at, created_by, updated_at)
     VALUES ('us-boston', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'seed', ?)`,
  );
  for (const [type, a, f, facility, physician, therapist, user, p, note] of rows) {
    add.run(type, day(a), f === null ? null : day(f), facility, physician, therapist, user, p === null ? null : patients[p % patients.length], note, ts, ts);
  }
}

// UC-05 Purchase order (Nymbl's Purchasing → New Purchase Order, 25.11.2026). The clinic creates the purchase order in
// the EMR; its lines go straight to BC's Order Item Request API (no purchasing web app). BC validates each line, turns
// valid ones into purchase orders and parks the rest for approval; the EMR reads the status back (Order Status API).
export const PO_MANUAL_STATUSES = ['open', 'on_hold', 'cancelled'];
export const PO_LINE_TYPES = ['Patient', 'Stock', 'Supplies'];

function migratePurchasing(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS purchase_orders (
      id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, po_no TEXT NOT NULL UNIQUE, reference TEXT,
      date_ordered TEXT, date_expected TEXT, manual_status TEXT NOT NULL,
      delivery_location TEXT, attn TEXT, street TEXT, city TEXT, state TEXT, zip TEXT, country TEXT, notes TEXT,
      discount REAL NOT NULL DEFAULT 0, add_charges REAL NOT NULL DEFAULT 0, restocking REAL NOT NULL DEFAULT 0,
      sales_tax REAL NOT NULL DEFAULT 0, shipping REAL NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL, created_by TEXT,
      -- Sending to BC: pending → sent (or failed); bc_state is BC's overall Order Status.
      bc_status TEXT NOT NULL CHECK (bc_status IN ('pending', 'sent', 'failed', 'not_sent')),
      bc_state TEXT, bc_attempts INTEGER NOT NULL DEFAULT 0, bc_next_at TEXT, bc_error TEXT, bc_synced_at TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_po_tenant ON purchase_orders(tenant_id, created_at);
    CREATE TABLE IF NOT EXISTS purchase_order_lines (
      id INTEGER PRIMARY KEY AUTOINCREMENT, po_id TEXT NOT NULL REFERENCES purchase_orders(id), line_no INTEGER NOT NULL,
      patient_id TEXT, order_id TEXT, branch TEXT NOT NULL, practitioner TEXT,
      item_no TEXT NOT NULL, description TEXT, category TEXT, unit TEXT NOT NULL,
      list_price REAL NOT NULL, discount REAL NOT NULL DEFAULT 0, pur_price REAL NOT NULL, qty INTEGER NOT NULL,
      patient_sale_price REAL, manufacturer TEXT, vendor TEXT, vendor_phone TEXT, serial_no TEXT, type TEXT,
      one_time INTEGER NOT NULL DEFAULT 0, split INTEGER NOT NULL DEFAULT 0, rma TEXT,
      additional REAL NOT NULL DEFAULT 0, sales_tax REAL NOT NULL DEFAULT 0, shipping REAL NOT NULL DEFAULT 0,
      comments TEXT, warranty TEXT,
      bc_status TEXT, bc_po_no TEXT, bc_reason TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_pol_po ON purchase_order_lines(po_id);
  `);
}

// Billing → Claims (Nymbl mock-up, 25.11.2026): one claim per delivered prescription, billed to the patient's payer
// (or Self Pay). The claim is the EMR's work item toward the payer; the money side (job, insurer's share, invoices)
// is in Business Central (UC-04).
export const CLAIM_STATUSES = ['new', 'submitted', 'paid', 'denied', 'written_off'];

function migrateClaims(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS claims (
      id               INTEGER PRIMARY KEY AUTOINCREMENT,
      tenant_id        TEXT NOT NULL,
      order_id         TEXT NOT NULL UNIQUE REFERENCES orders(id),
      patient_id       TEXT NOT NULL,
      payer            TEXT NOT NULL,
      total            REAL NOT NULL,
      paid             REAL NOT NULL DEFAULT 0,
      status           TEXT NOT NULL CHECK (status IN ('new', 'submitted', 'paid', 'denied', 'written_off')),
      follow_up        INTEGER NOT NULL DEFAULT 0,
      date_of_service  TEXT NOT NULL,
      assigned_to      TEXT,
      created_at       TEXT NOT NULL,
      status_at        TEXT NOT NULL,
      submitted_at     TEXT,
      last_payment_at  TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_claims_tenant ON claims(tenant_id, status);
  `);
  // Claim numbers start at 800, like a clinic that has been billing for a while.
  if (!db.prepare("SELECT 1 FROM sqlite_sequence WHERE name = 'claims'").get()) {
    db.prepare("INSERT INTO sqlite_sequence (name, seq) VALUES ('claims', 799)").run();
  }
  // Prescriptions delivered before claims existed get their claim now, dated by their delivery.
  const missing = db.prepare(
    `SELECT o.id, o.tenant_id, o.patient_id,
            (SELECT MAX(at) FROM order_events e WHERE e.order_id = o.id AND e.type = 'status' AND e.status = 'delivered') AS delivered_at,
            (SELECT actor FROM order_events e WHERE e.order_id = o.id AND e.type = 'status' AND e.status = 'delivered' ORDER BY e.id DESC LIMIT 1) AS actor
     FROM orders o LEFT JOIN claims c ON c.order_id = o.id
     WHERE o.status = 'delivered' AND c.id IS NULL ORDER BY o.created_at`,
  ).all();
  for (const o of missing) createClaim(db, { orderId: o.id, tenantId: o.tenant_id, patientId: o.patient_id, at: o.delivered_at ?? new Date().toISOString(), user: o.actor });
}

/** A new claim for a delivered prescription. Called inside the delivery transaction (orders.js) and by the backfill. */
export function createClaim(db, { orderId, tenantId, patientId, at, user }) {
  if (db.prepare('SELECT 1 FROM claims WHERE order_id = ?').get(orderId)) return;
  const payer = db.prepare(
    `SELECT pay.NAME AS name FROM encounters e JOIN payers pay ON pay.Id = e.PAYER WHERE e.PATIENT = ? ORDER BY e.START DESC LIMIT 1`,
  ).get(patientId)?.name;
  const total = db.prepare('SELECT ROUND(SUM(qty * unit_price), 2) AS t FROM order_items WHERE order_id = ?').get(orderId).t ?? 0;
  db.prepare(
    `INSERT INTO claims (tenant_id, order_id, patient_id, payer, total, status, date_of_service, assigned_to, created_at, status_at)
     VALUES (?, ?, ?, ?, ?, 'new', ?, ?, ?, ?)`,
  ).run(tenantId, orderId, patientId, !payer || payer === 'NO_INSURANCE' ? 'Self Pay' : payer, total, at.slice(0, 10), user ?? null, at, at);
}

// Scheduling (Nymbl mock-up, 25.11.2026): appointments at the clinic, optionally for a prescription (case).
// `start` is the clinic's local time, YYYY-MM-DDTHH:MM. Stays in the EMR: nothing goes to Business Central.
export const APPOINTMENT_TYPES = ['Evaluation', 'Casting / measurement', 'Fitting', 'Delivery', 'Follow-up', 'Adjustment'];
export const APPOINTMENT_STATUSES = ['scheduled', 'confirmed', 'checked_in', 'completed', 'cancelled', 'no_show'];

function migrateAppointments(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS appointments (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      tenant_id    TEXT NOT NULL,
      patient_id   TEXT NOT NULL,
      order_id     TEXT,
      provider     TEXT NOT NULL,
      start        TEXT NOT NULL,
      duration_min INTEGER NOT NULL,
      type         TEXT NOT NULL,
      status       TEXT NOT NULL CHECK (status IN ('scheduled', 'confirmed', 'checked_in', 'completed', 'cancelled', 'no_show')),
      notes        TEXT,
      created_at   TEXT NOT NULL,
      created_by   TEXT,
      updated_at   TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_appointments_tenant ON appointments(tenant_id, start);
  `);
  seedAppointments(db);
}

/** Made-up appointments for the Boston clinic in the coming days, so Scheduling has something to show. Empty table only. */
function seedAppointments(db) {
  if (db.prepare('SELECT COUNT(*) AS n FROM appointments').get().n) return;
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'patients'").get()) return;
  const patients = db.prepare(
    `SELECT p.Id FROM patients p LEFT JOIN patient_details d ON d.patient_id = p.Id
     WHERE p.TENANT = 'us-boston' AND p.DEATHDATE = ''
     ORDER BY EXISTS (SELECT 1 FROM orders o WHERE o.patient_id = p.Id) DESC, d.patient_no LIMIT 6`,
  ).all();
  if (!patients.length) return;
  const orderOf = (patientId) => db.prepare('SELECT id FROM orders WHERE patient_id = ? ORDER BY created_at DESC LIMIT 1').get(patientId)?.id ?? null;
  const at = (days, hhmm) => {
    const d = new Date(Date.now() + days * 86400000);
    const iso = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    return `${iso}T${hhmm}`;
  };
  const rows = [
    [0, 0, '09:00', 60, 'Fitting', 'confirmed'],
    [1, 0, '10:30', 30, 'Follow-up', 'scheduled'],
    [2, 1, '13:00', 90, 'Casting / measurement', 'scheduled'],
    [0, 2, '11:00', 45, 'Delivery', 'scheduled'],
    [3, 3, '09:30', 60, 'Evaluation', 'scheduled'],
    [4, 4, '14:00', 30, 'Adjustment', 'scheduled'],
    [5, -1, '15:00', 30, 'Follow-up', 'completed'],
  ];
  const ts = new Date().toISOString();
  const add = db.prepare(
    `INSERT INTO appointments (tenant_id, patient_id, order_id, provider, start, duration_min, type, status, created_at, created_by, updated_at)
     VALUES ('us-boston', ?, ?, 'Dana Whitfield', ?, ?, ?, ?, ?, 'seed', ?)`,
  );
  for (const [i, days, hhmm, minutes, type, status] of rows) {
    const p = patients[i % patients.length];
    add.run(p.Id, ['Fitting', 'Delivery', 'Casting / measurement'].includes(type) ? orderOf(p.Id) : null, at(days, hhmm), minutes, type, status, ts, ts);
  }
}

// LMN (Letter of Medical Necessity) evaluations, Nymbl's "LMN Patient Dashboard" (mock-up, 25.11.2026): a therapist
// evaluates the patient so the insurer accepts the prescription. Clinical documentation: never sent to BC.
export const LMN_STATUSES = ['started', 'scheduled', 'completed', 'failed', 'signed'];

function migrateLmn(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS lmn_evaluations (
      id               INTEGER PRIMARY KEY AUTOINCREMENT,
      tenant_id        TEXT NOT NULL,
      patient_id       TEXT NOT NULL,
      order_id         TEXT,
      therapist        TEXT NOT NULL,
      practitioner     TEXT,
      status           TEXT NOT NULL CHECK (status IN ('started', 'scheduled', 'completed', 'failed', 'signed')),
      appointment_date TEXT,
      uploaded         INTEGER NOT NULL DEFAULT 0,
      notes            TEXT,
      created_at       TEXT NOT NULL,
      created_by       TEXT,
      updated_at       TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_lmn_tenant ON lmn_evaluations(tenant_id, created_at);
  `);
  seedLmn(db);
}

/** A few made-up evaluations for the Boston clinic, so the dashboard has something to show. Only into an empty table. */
function seedLmn(db) {
  if (db.prepare('SELECT COUNT(*) AS n FROM lmn_evaluations').get().n) return;
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'patients'").get()) return;
  // Patients with prescriptions first, so evaluations link to a prescription (e.g. #109 Lucie Davis).
  const patients = db.prepare(
    `SELECT p.Id FROM patients p LEFT JOIN patient_details d ON d.patient_id = p.Id
     WHERE p.TENANT = 'us-boston' AND p.DEATHDATE = ''
     ORDER BY EXISTS (SELECT 1 FROM orders o WHERE o.patient_id = p.Id) DESC, d.patient_no LIMIT 4`,
  ).all();
  if (!patients.length) return;
  const orderOf = (patientId) => db.prepare('SELECT id FROM orders WHERE patient_id = ? ORDER BY created_at LIMIT 1').get(patientId)?.id ?? null;
  const daysAgo = (n) => new Date(Date.now() - n * 86400000).toISOString();
  const rows = [
    [0, 'Morgan Ellis, PT', 'started', null, 0, 64],
    [1, 'Riley Chen, PT', 'failed', daysAgo(40).slice(0, 10), 0, 45],
    [2, 'Morgan Ellis, PT', 'scheduled', daysAgo(-5).slice(0, 10), 0, 9],
    [3, 'Avery Brooks, OT', 'signed', daysAgo(20).slice(0, 10), 1, 28],
  ];
  const add = db.prepare(
    `INSERT INTO lmn_evaluations (tenant_id, patient_id, order_id, therapist, practitioner, status, appointment_date, uploaded,
                                  created_at, created_by, updated_at)
     VALUES ('us-boston', ?, ?, ?, 'Dana Whitfield', ?, ?, ?, ?, 'seed', ?)`,
  );
  for (const [i, therapist, status, appt, uploaded, age] of rows) {
    const p = patients[i % patients.length];
    add.run(p.Id, orderOf(p.Id), therapist, status, appt, uploaded, daysAgo(age), daysAgo(age));
  }
}

// UC-01/UC-02: what the New Patient Intake form and the patient list need beyond the Synthea `patients` table
// (which already has MIDDLE, SSN and MARITAL). One row per patient. Never sent to Business Central (ADR-0003).
export const PATIENT_STATUSES = ['active', 'inactive'];

function migratePatientDetails(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS patient_details (
      patient_id           TEXT PRIMARY KEY,
      patient_no           INTEGER NOT NULL UNIQUE,
      preferred_name       TEXT,
      primary_branch       TEXT NOT NULL,
      primary_practitioner TEXT,
      status               TEXT NOT NULL CHECK (status IN ('active', 'inactive')),
      employment           TEXT,
      address2             TEXT,
      country              TEXT,
      phone_cell           TEXT,
      phone_home           TEXT,
      phone_work           TEXT,
      email                TEXT,
      hospital_id          TEXT,
      created_at           TEXT NOT NULL,
      created_by           TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_patient_details_branch ON patient_details(primary_branch, status);
  `);
  // Patients from Synthea (or registered before UC-01) get a details row: a patient number, their clinic as primary
  // branch, and status inactive if deceased. Numbering continues from the highest number in this region's database.
  const hasPatients = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'patients'").get();
  if (!hasPatients) return;
  const missing = db.prepare(
    `SELECT p.Id, p.TENANT, p.DEATHDATE FROM patients p
     LEFT JOIN patient_details d ON d.patient_id = p.Id WHERE d.patient_id IS NULL ORDER BY p.rowid`,
  ).all();
  if (!missing.length) return;
  let next = nextPatientNo(db);
  const add = db.prepare(
    `INSERT INTO patient_details (patient_id, patient_no, primary_branch, status, created_at, created_by)
     VALUES (?, ?, ?, ?, ?, 'migration')`,
  );
  const now = new Date().toISOString();
  db.exec('BEGIN');
  try {
    for (const p of missing) add.run(p.Id, next++, p.TENANT || '', p.DEATHDATE ? 'inactive' : 'active', now);
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}

/** Next patient number in this region's database. Numbers start at 100, like a clinic's patient register. */
export function nextPatientNo(db) {
  return (db.prepare('SELECT MAX(patient_no) AS n FROM patient_details').get().n ?? 99) + 1;
}
