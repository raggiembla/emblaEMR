import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));

export const DB_PATH = process.env.BC_DB ?? path.join(here, '..', 'data', 'bc.db');

// Item master. BC owns it; the EMR fetches it through Get Items. HCPCS L-codes are real US codes;
// names are generic and prices are made up. Serial-tracked items need a Serial No. when posted to a job.
const ITEMS = [
  // no, description, item category, order type, HCPCS, unit price, tracking, stock at MAIN
  ['PRO-1001', 'Below-knee prosthesis, molded socket, endoskeletal', 'Lower limb prosthesis', 'prosthesis', 'L5301', 4200, 'serial', 8],
  ['PRO-1002', 'Above-knee prosthesis, endoskeletal', 'Lower limb prosthesis', 'prosthesis', 'L5321', 7800, 'serial', 5],
  ['PRO-1101', 'Silicone/gel suspension liner', 'Prosthetic component', 'prosthesis', 'L5673', 1650, 'none', 20],
  ['PRO-1102', 'Energy-storing carbon foot', 'Prosthetic component', 'prosthesis', 'L5981', 3900, 'serial', 6],
  ['PRO-1103', 'Microprocessor knee', 'Prosthetic component', 'prosthesis', 'L5856', 28500, 'serial', 2],
  ['PRO-1201', 'Myoelectric hand, articulating digits', 'Upper limb prosthesis', 'prosthesis', 'L6880', 18900, 'serial', 1],
  ['ORT-2001', 'Thoracic-lumbar-sacral orthosis (TLSO), scoliosis', 'Spinal orthosis', 'orthosis', 'L1200', 3400, 'none', 10],
  ['ORT-2002', 'Scoliosis body jacket, molded to patient model', 'Spinal orthosis', 'orthosis', 'L1300', 4100, 'none', 10],
  ['ORT-2003', 'Lumbar-sacral orthosis (LSO), prefabricated', 'Spinal orthosis', 'orthosis', 'L0650', 950, 'none', 25],
  ['ORT-2101', 'Ankle-foot orthosis (AFO), custom, plastic with ankle joint', 'Lower limb orthosis', 'orthosis', 'L1970', 1350, 'none', 15],
  ['ORT-2102', 'Ankle-foot orthosis (AFO), prefabricated', 'Lower limb orthosis', 'orthosis', 'L1906', 280, 'none', 40],
  ['ORT-2201', 'Foot insert, molded to patient model', 'Foot orthosis', 'orthosis', 'L3000', 420, 'none', 40],
];

// Mapping Setup: Source Type + External Value → Local Value (C4 model). BC owns it, so an EMR sends its own codes
// and Finance maintains the mapping here (ADR-0001 rev. 2). CB-KOM-20 (compression stocking) is deliberately
// left unmapped to show what a mapping gap looks like.
const MAPPING = [
  ['CLINICBUDDY', 'article', 'CB-UB-301', 'PRO-1001'],
  ['CLINICBUDDY', 'article', 'CB-LIN-10', 'PRO-1101'],
  ['CLINICBUDDY', 'article', 'CB-FOT-55', 'PRO-1102'],
  ['CLINICBUDDY', 'article', 'CB-KNA-90', 'PRO-1103'],
  ['CLINICBUDDY', 'article', 'CB-AFO-12', 'ORT-2101'],
  ['CLINICBUDDY', 'article', 'CB-AFO-02', 'ORT-2102'],
  ['CLINICBUDDY', 'article', 'CB-INL-01', 'ORT-2201'],
  ['CLINICBUDDY', 'payer', 'REG-STHLM', 'Region Stockholm'],
  ['CLINICBUDDY', 'payer', 'REG-VGR', 'Västra Götalandsregionen'],
  ['CLINICBUDDY', 'payer', 'HELFO', 'HELFO'],
  // Every clinic draws from location MAIN in this simulation.
  ['CLINICBUDDY', 'clinic', 'STO-01', 'MAIN'],
  ['CLINICBUDDY', 'clinic', 'GBG-01', 'MAIN'],
  ['CLINICBUDDY', 'clinic', 'OSL-01', 'MAIN'],
];

// emblaEMR's clinics → BC location. Like ClinicBuddy's, every clinic draws from location MAIN in this simulation.
// Reykjavík and Sydney are left out on purpose: their regions send no patient cases to BC (data residency).
const EMBLAEMR_MAPPING = [
  ['EMBLAEMR', 'clinic', 'us-boston', 'MAIN'],
  ['EMBLAEMR', 'clinic', 'us-worcester', 'MAIN'],
];

// Nonstock (catalog) items: what Profisee's vendor price lists offer beyond the BC item list. Made-up vendors and
// prices; HCPCS codes are real. A CPO can request one; BC then creates the item from it.
const CATALOG = [
  // entry no., vendor item no., description, vendor, manufacturer, item category, order type, HCPCS, unit cost, tracking
  ['NS-0001', 'NW-PK-2Y', 'Microprocessor knee, 2-year warranty kit', 'Northwind Prosthetics', 'Northwind Prosthetics', 'Prosthetic component', 'prosthesis', 'L5856', 16900, 'serial'],
  ['NS-0002', 'NW-VAC-01', 'Vacuum suspension pump, elevated', 'Northwind Prosthetics', 'Northwind Prosthetics', 'Prosthetic component', 'prosthesis', 'L5781', 2150, 'serial'],
  ['NS-0003', 'NW-SLV-03', 'Suspension sleeve, gel', 'Northwind Prosthetics', 'Northwind Prosthetics', 'Prosthetic component', 'prosthesis', 'L5685', 160, 'none'],
  ['NS-0004', 'CO-KAFO-11', 'Knee-ankle-foot orthosis (KAFO), custom', 'Contoso Orthotics', 'Contoso Orthotics', 'Lower limb orthosis', 'orthosis', 'L2000', 1900, 'none'],
  ['NS-0005', 'CO-WHO-04', 'Wrist-hand orthosis, prefabricated', 'Contoso Orthotics', 'Contoso Orthotics', 'Upper limb orthosis', 'orthosis', 'L3807', 95, 'none'],
  ['NS-0006', 'CO-CRO-02', 'Cranial remolding orthosis', 'Contoso Orthotics', 'Contoso Orthotics', 'Cranial orthosis', 'orthosis', 'L0112', 1450, 'none'],
];

// ---- Jakob's EMR API spec (Confluence "API's in relation to EMR", aligned 1.12.2026) ----
// Customers are payers, never patients. One customer, PATIENTS, takes every invoice to a patient (self pay and
// co-payments); the name on such an invoice comes with the request, if at all. Price groups drive GetSalesPrices.
const PAYERS = [
  // no, name, address, post code, city, price group
  ['P-MEDICARE', 'Medicare', 'PO Box 6703', '46206', 'Indianapolis IN', 'MEDICARE'],
  ['P-MEDICAID', 'Medicaid', 'PO Box 9118', '02171', 'Quincy MA', 'MEDICAID'],
  ['P-DUAL', 'Dual Eligible', 'PO Box 9118', '02171', 'Quincy MA', 'MEDICAID'],
  ['P-AETNA', 'Aetna', 'PO Box 14079', '40512', 'Lexington KY', 'COMMERCIAL'],
  ['P-ANTHEM', 'Anthem', 'PO Box 105187', '30348', 'Atlanta GA', 'COMMERCIAL'],
  ['P-BCBS', 'Blue Cross Blue Shield', 'PO Box 986020', '02298', 'Boston MA', 'COMMERCIAL'],
  ['P-CIGNA', 'Cigna Health', 'PO Box 188061', '37422', 'Chattanooga TN', 'COMMERCIAL'],
  ['P-HUMANA', 'Humana', 'PO Box 14601', '40512', 'Lexington KY', 'COMMERCIAL'],
  ['P-UHC', 'UnitedHealthcare', 'PO Box 740800', '30374', 'Atlanta GA', 'COMMERCIAL'],
  ['PATIENTS', 'Patient invoices (self pay, co-payments)', '', '', '', 'RETAIL'],
];
// Share of the base (Medicare-like) price per price group, for GetSalesPrices.
const PRICE_GROUPS = { MEDICARE: 1, MEDICAID: 0.8, COMMERCIAL: 1.15, RETAIL: 1 };
// Clinicians as BC resources (Code[20]: first initial + last name), for jobs, purchase requests, scans and hours.
// The same people as the EMR's demo users; names are made up.
const RESOURCES = [
  ['DWHITFIELD', 'Dana Whitfield', 'HOUR', 95], ['JLEE', 'Jordan Lee', 'HOUR', 95], ['MHALE', 'Morgan Hale', 'HOUR', 110],
  ['TECH-BOS', 'Boston clinic technician', 'HOUR', 60],
];

/** A stable made-up EAN-13 for an item no.: prefix 569 (Iceland), 9 digits from the item no., check digit. */
export function barcodeFor(itemNo) {
  let h = 0;
  for (const ch of itemNo) h = (h * 31 + ch.charCodeAt(0)) % 1e9;
  const body = `569${String(h).padStart(9, '0')}`;
  const sum = [...body].reduce((s, d, i) => s + Number(d) * (i % 2 ? 3 : 1), 0);
  return body + ((10 - (sum % 10)) % 10);
}

export function openDb() {
  const db = new DatabaseSync(DB_PATH);
  db.exec('PRAGMA journal_mode = WAL');
  // Wait for another writer's lock (a script: Profisee sync, test-data reset, backup) instead of failing at once.
  db.exec('PRAGMA busy_timeout = 10000');
  db.exec(`
    CREATE TABLE IF NOT EXISTS ws_integration_setup (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS items (
      no TEXT PRIMARY KEY, description TEXT NOT NULL, item_category TEXT NOT NULL, order_type TEXT NOT NULL,
      hcpcs TEXT, unit_price REAL NOT NULL, tracking TEXT NOT NULL DEFAULT 'none'
    );
    CREATE TABLE IF NOT EXISTS item_stock (
      item_no TEXT NOT NULL REFERENCES items(no), location TEXT NOT NULL, qty INTEGER NOT NULL,
      PRIMARY KEY (item_no, location)
    );
    CREATE TABLE IF NOT EXISTS customers (
      no TEXT PRIMARY KEY, external_id TEXT NOT NULL UNIQUE, name TEXT NOT NULL, address TEXT, created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS jobs (
      no TEXT PRIMARY KEY, external_id TEXT NOT NULL UNIQUE, customer_no TEXT NOT NULL REFERENCES customers(no),
      description TEXT, job_template TEXT NOT NULL, status TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS job_ledger_entries (
      id INTEGER PRIMARY KEY AUTOINCREMENT, external_id TEXT NOT NULL UNIQUE, job_no TEXT NOT NULL REFERENCES jobs(no),
      item_no TEXT NOT NULL REFERENCES items(no), qty INTEGER NOT NULL, unit_price REAL NOT NULL,
      serial_no TEXT, location TEXT NOT NULL, posted_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS job_planning_lines (
      id INTEGER PRIMARY KEY AUTOINCREMENT, external_id TEXT NOT NULL UNIQUE, job_no TEXT NOT NULL REFERENCES jobs(no),
      line_type TEXT NOT NULL, bill_to TEXT NOT NULL, amount REAL NOT NULL, invoice_no TEXT, created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS sales_invoices (
      no TEXT PRIMARY KEY, job_no TEXT NOT NULL REFERENCES jobs(no), bill_to TEXT NOT NULL, amount REAL NOT NULL, posted_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS api_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT NOT NULL, direction TEXT NOT NULL, method TEXT NOT NULL, path TEXT NOT NULL,
      status INTEGER, correlation_id TEXT, consumer TEXT, duration_ms INTEGER, error TEXT
    );
    CREATE TABLE IF NOT EXISTS subscriptions (
      id TEXT PRIMARY KEY, notification_url TEXT NOT NULL UNIQUE, resource TEXT NOT NULL, created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS mapping_setup (
      source_type TEXT NOT NULL, kind TEXT NOT NULL, external_value TEXT NOT NULL, local_value TEXT NOT NULL,
      modified_at TEXT NOT NULL, PRIMARY KEY (source_type, kind, external_value)
    );
    -- Integration exceptions: calls BC rejected for a reason a person in BC must fix (today: a missing mapping).
    CREATE TABLE IF NOT EXISTS integration_exceptions (
      source_type TEXT NOT NULL, kind TEXT NOT NULL, external_value TEXT NOT NULL, status TEXT NOT NULL,
      occurrences INTEGER NOT NULL, first_seen TEXT NOT NULL, last_seen TEXT NOT NULL, last_path TEXT,
      resolved_at TEXT, PRIMARY KEY (source_type, kind, external_value)
    );
  `);
  // Replenishment (added 12.11.2026): reorder point and reorder quantity per item, like the Planning fields on
  // a BC item card, and purchase orders that are received into stock (PO Receipt).
  const itemCols = db.prepare('PRAGMA table_info(items)').all().map((c) => c.name);
  if (!itemCols.includes('reorder_point')) db.exec('ALTER TABLE items ADD COLUMN reorder_point INTEGER');
  if (!itemCols.includes('reorder_qty')) db.exec('ALTER TABLE items ADD COLUMN reorder_qty INTEGER');
  db.exec(`
    CREATE TABLE IF NOT EXISTS purchase_orders (
      no TEXT PRIMARY KEY, item_no TEXT NOT NULL REFERENCES items(no), location TEXT NOT NULL, qty INTEGER NOT NULL,
      vendor TEXT NOT NULL, status TEXT NOT NULL CHECK (status IN ('Open', 'Received')), source TEXT NOT NULL,
      created_at TEXT NOT NULL, received_at TEXT
    );
  `);

  // UC-03 (24.11.2026): Create Job carries the link fields from the target flow: which EMR, its patient ID and case
  // number, and the clinic's BC location (column clinic_code, resolved through Mapping Setup kind 'clinic').
  const jobCols = db.prepare('PRAGMA table_info(jobs)').all().map((c) => c.name);
  for (const col of ['source_type', 'emr_patient_id', 'emr_case_no', 'clinic_code']) {
    if (!jobCols.includes(col)) db.exec(`ALTER TABLE jobs ADD COLUMN ${col} TEXT`);
  }

  // UC-05 Purchase order (25.11.2026): Order Item Request staging. An EMR sends a purchase order's lines; BC validates
  // each line: valid lines become purchase orders, the rest wait for approval in BC (Einar Freyr's target flow).
  db.exec(`
    CREATE TABLE IF NOT EXISTS order_item_requests (
      external_id TEXT PRIMARY KEY, source_type TEXT NOT NULL, clinic_code TEXT NOT NULL, location TEXT NOT NULL,
      reference TEXT, created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS order_item_request_lines (
      id INTEGER PRIMARY KEY AUTOINCREMENT, request_id TEXT NOT NULL REFERENCES order_item_requests(external_id),
      external_id TEXT NOT NULL UNIQUE, item_no TEXT NOT NULL, qty INTEGER NOT NULL, unit_cost REAL NOT NULL,
      job_no TEXT, status TEXT NOT NULL CHECK (status IN ('Ordered', 'Pending Approval', 'Rejected')),
      reason TEXT, po_no TEXT, created_at TEXT NOT NULL, decided_at TEXT
    );
  `);
  const poCols = db.prepare('PRAGMA table_info(purchase_orders)').all().map((c) => c.name);
  if (!poCols.includes('unit_cost')) db.exec('ALTER TABLE purchase_orders ADD COLUMN unit_cost REAL');
  if (!poCols.includes('job_no')) db.exec('ALTER TABLE purchase_orders ADD COLUMN job_no TEXT');

  // UC-07 Purchase request in BC (1.12.2026, from Jakob's Confluence pages "Purchase request" and "API's in relation to
  // EMR"). The CPO's purchase request is a BC page, opened from the EMR with the job no.; no Purchase Module in between.
  //  - catalog_items: BC's standard Nonstock (Catalog) Items, fed from Profisee's vendor price lists. Requesting one
  //    creates the BC item from it (standard "Create Item" on a nonstock item).
  //  - purchase_requests / _lines: the request header (delivery instructions, acute, ordered on website) and its lines,
  //    with Jakob's statuses: Requested, On Hold, To Be Ordered, Ordered, Received, Canceled.
  db.exec(`
    CREATE TABLE IF NOT EXISTS catalog_items (
      entry_no TEXT PRIMARY KEY, vendor_item_no TEXT NOT NULL, description TEXT NOT NULL, vendor TEXT NOT NULL,
      manufacturer TEXT, item_category TEXT NOT NULL, order_type TEXT NOT NULL, hcpcs TEXT, unit_cost REAL NOT NULL,
      tracking TEXT NOT NULL DEFAULT 'none', item_no TEXT
    );
    CREATE TABLE IF NOT EXISTS purchase_requests (
      no TEXT PRIMARY KEY, job_no TEXT NOT NULL REFERENCES jobs(no), resource_no TEXT, patient_id TEXT, location TEXT NOT NULL,
      delivery_to TEXT, delivery_note TEXT, requested_date TEXT, acute INTEGER NOT NULL DEFAULT 0,
      ordered_on_website INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS purchase_request_lines (
      id INTEGER PRIMARY KEY AUTOINCREMENT, request_no TEXT NOT NULL REFERENCES purchase_requests(no),
      item_no TEXT NOT NULL, qty INTEGER NOT NULL, unit_cost REAL NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('Requested', 'On Hold', 'To Be Ordered', 'Ordered', 'Received', 'Canceled')),
      reason TEXT, po_no TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
    );
  `);
  const poCols2 = db.prepare('PRAGMA table_info(purchase_orders)').all().map((c) => c.name);
  if (!poCols2.includes('promised_date')) db.exec('ALTER TABLE purchase_orders ADD COLUMN promised_date TEXT');
  if (!poCols2.includes('requested_date')) db.exec('ALTER TABLE purchase_orders ADD COLUMN requested_date TEXT');
  // 1 = sent to the vendor (EDI/mail), 0 = not sent because the CPO already ordered on the vendor's website.
  if (!itemCols.includes('vendor_item_no')) db.exec('ALTER TABLE items ADD COLUMN vendor_item_no TEXT');
  if (!poCols2.includes('sent_to_vendor')) db.exec('ALTER TABLE purchase_orders ADD COLUMN sent_to_vendor INTEGER NOT NULL DEFAULT 1');
  if (!db.prepare('SELECT COUNT(*) AS n FROM catalog_items').get().n) {
    const c = db.prepare('INSERT INTO catalog_items VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)');
    for (const row of CATALOG) c.run(...row);
  }
  // Real Profisee items (1.12.2026): Embla's test APIM serves Profisee's clinic item list (clinicCommercial/v1/clinicitem,
  // ~1M rows: vendor items in many currencies, mapped to clinic NAV codes). scripts/profisee-sync.mjs mirrors a slice of
  // it into profisee_items, run by hand on a developer PC only. Company data: bc/data is git-ignored and the public demo
  // never runs the sync. Rows with a name, vendor item no. and price also become catalog items (entry no. PF-<code>).
  const catCols = db.prepare('PRAGMA table_info(catalog_items)').all().map((c) => c.name);
  if (!catCols.includes('source')) db.exec("ALTER TABLE catalog_items ADD COLUMN source TEXT NOT NULL DEFAULT 'demo'");
  if (!catCols.includes('currency')) db.exec('ALTER TABLE catalog_items ADD COLUMN currency TEXT');
  if (!catCols.includes('vendor_unit_cost')) db.exec('ALTER TABLE catalog_items ADD COLUMN vendor_unit_cost REAL');
  if (!catCols.includes('uom')) db.exec('ALTER TABLE catalog_items ADD COLUMN uom TEXT');
  if (!catCols.includes('profisee_code')) db.exec('ALTER TABLE catalog_items ADD COLUMN profisee_code TEXT');
  // An item created from a catalog entry keeps the catalog's vendor (e.g. Ossur Americas Inc), not a made-up one.
  if (!db.prepare('PRAGMA table_info(items)').all().some((c) => c.name === 'vendor')) db.exec('ALTER TABLE items ADD COLUMN vendor TEXT');
  db.exec('CREATE TABLE IF NOT EXISTS profisee_items (code TEXT PRIMARY KEY, data TEXT NOT NULL, page TEXT, synced_at TEXT NOT NULL)');

  // Full-text search on the catalog (3.12.2026): an FTS5 index over catalog_items, so a search finds the words in any
  // order, by prefix ("bala*"), ranked by relevance, without reading all ~120k rows (LIKE '%…%' did). External content:
  // the index points at catalog_items' rowids; triggers keep it in step, and it is rebuilt at every start (~0.3 s), since
  // a VACUUM (e.g. a backup copy) may renumber those rowids. Tokens keep '-', '.' and '/' (item nos. like CB-UB-301).
  db.exec(`
    CREATE VIRTUAL TABLE IF NOT EXISTS catalog_fts USING fts5(description, vendor_item_no, vendor, hcpcs, entry_no,
      content='catalog_items', content_rowid='rowid', tokenize="unicode61 remove_diacritics 2 tokenchars '-./'");
    CREATE TRIGGER IF NOT EXISTS catalog_fts_ai AFTER INSERT ON catalog_items BEGIN
      INSERT INTO catalog_fts(rowid, description, vendor_item_no, vendor, hcpcs, entry_no)
      VALUES (new.rowid, new.description, new.vendor_item_no, new.vendor, new.hcpcs, new.entry_no);
    END;
    CREATE TRIGGER IF NOT EXISTS catalog_fts_ad AFTER DELETE ON catalog_items BEGIN
      INSERT INTO catalog_fts(catalog_fts, rowid, description, vendor_item_no, vendor, hcpcs, entry_no)
      VALUES ('delete', old.rowid, old.description, old.vendor_item_no, old.vendor, old.hcpcs, old.entry_no);
    END;
    CREATE TRIGGER IF NOT EXISTS catalog_fts_au AFTER UPDATE OF description, vendor_item_no, vendor, hcpcs, entry_no ON catalog_items BEGIN
      INSERT INTO catalog_fts(catalog_fts, rowid, description, vendor_item_no, vendor, hcpcs, entry_no)
      VALUES ('delete', old.rowid, old.description, old.vendor_item_no, old.vendor, old.hcpcs, old.entry_no);
      INSERT INTO catalog_fts(rowid, description, vendor_item_no, vendor, hcpcs, entry_no)
      VALUES (new.rowid, new.description, new.vendor_item_no, new.vendor, new.hcpcs, new.entry_no);
    END;
  `);
  db.exec("INSERT INTO catalog_fts(catalog_fts) VALUES('rebuild')");

  // UC-06 Item not in catalogue (3.12.2026, BC option): a purchase request line may ask for an item BC doesn't have yet.
  // The line waits as 'Pending Item Creation' without an item no. until the Master data team approves the
  // New Item Request. SQLite can't change a CHECK or NOT NULL in place, so purchase_request_lines is rebuilt once.
  const prlSql = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'purchase_request_lines'").get()?.sql ?? '';
  if (!prlSql.includes('Pending Item Creation')) {
    db.exec(`
      BEGIN;
      CREATE TABLE purchase_request_lines_new (
        id INTEGER PRIMARY KEY AUTOINCREMENT, request_no TEXT NOT NULL REFERENCES purchase_requests(no),
        item_no TEXT, qty INTEGER NOT NULL, unit_cost REAL NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('Requested', 'On Hold', 'To Be Ordered', 'Ordered', 'Received', 'Canceled', 'Pending Item Creation')),
        reason TEXT, po_no TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
      );
      INSERT INTO purchase_request_lines_new SELECT id, request_no, item_no, qty, unit_cost, status, reason, po_no, created_at, updated_at FROM purchase_request_lines;
      DROP TABLE purchase_request_lines;
      ALTER TABLE purchase_request_lines_new RENAME TO purchase_request_lines;
      COMMIT;
    `);
  }
  db.exec(`
    CREATE TABLE IF NOT EXISTS new_item_requests (
      no TEXT PRIMARY KEY, line_id INTEGER NOT NULL UNIQUE REFERENCES purchase_request_lines(id),
      description TEXT NOT NULL, vendor TEXT NOT NULL, vendor_item_no TEXT NOT NULL, manufacturer TEXT, unit_cost REAL NOT NULL,
      category TEXT, hcpcs TEXT, tracking TEXT NOT NULL, one_time INTEGER NOT NULL DEFAULT 0, reason TEXT,
      status TEXT NOT NULL CHECK (status IN ('Pending', 'Approved', 'Rejected')), item_no TEXT, decision_note TEXT,
      requested_by TEXT, created_at TEXT NOT NULL, decided_at TEXT
    );
  `);

  // UC-08 Scan items to a job (1.12.2026, Jakob's "Process flow for scanning of Items"). BC's standard Item References
  // (type Bar Code) map a barcode to an item; the scan page posts job journal lines with lot or serial no.
  db.exec(`
    CREATE TABLE IF NOT EXISTS item_references (
      reference_no TEXT PRIMARY KEY, item_no TEXT NOT NULL REFERENCES items(no), reference_type TEXT NOT NULL DEFAULT 'Bar Code',
      uom TEXT NOT NULL DEFAULT 'PCS'
    );
  `);
  const jleCols = db.prepare('PRAGMA table_info(job_ledger_entries)').all().map((c) => c.name);
  for (const col of ['lot_no', 'resource_no', 'source']) {
    if (!jleCols.includes(col)) db.exec(`ALTER TABLE job_ledger_entries ADD COLUMN ${col} TEXT`);
  }
  if (!db.prepare('SELECT COUNT(*) AS n FROM mapping_setup').get().n) {
    const m = db.prepare('INSERT INTO mapping_setup VALUES (?, ?, ?, ?, ?)');
    for (const row of MAPPING) m.run(...row, new Date().toISOString());
  }
  // emblaEMR's clinics (tenant ids) → BC location. Added to existing databases too; Finance can change them.
  const addMapping = db.prepare('INSERT OR IGNORE INTO mapping_setup VALUES (?, ?, ?, ?, ?)');
  for (const row of EMBLAEMR_MAPPING) addMapping.run(...row, new Date().toISOString());

  if (!db.prepare('SELECT COUNT(*) AS n FROM items').get().n) {
    const item = db.prepare('INSERT INTO items VALUES (?, ?, ?, ?, ?, ?, ?)');
    const stock = db.prepare("INSERT INTO item_stock VALUES (?, 'MAIN', ?)");
    for (const [no, desc, cat, type, hcpcs, price, tracking, qty] of ITEMS) {
      item.run(no, desc, cat, type, hcpcs, price, tracking);
      stock.run(no, qty);
    }
    db.prepare("INSERT INTO ws_integration_setup VALUES ('job_template', 'OP-CLINIC')").run();
  }
  // UC-08: lot-tracked items for the scan flow. Two catalog items (not yet created in BC) and, once, two stock items
  // (liner, prefabricated AFO) as in real O&P stock, but only if never posted to a job, so earlier postings stay valid.
  db.prepare("UPDATE catalog_items SET tracking = 'lot' WHERE entry_no IN ('NS-0003', 'NS-0005') AND item_no IS NULL").run();
  // The liner and the prefabricated AFO become lot-tracked, as in real O&P stock. Earlier postings without a lot stay as
  // they are (real BC would not allow the change once entries exist; this is a simulation), and Post Item To Job from
  // an EMR (UC-04) does not require a lot no.; the scan page does.
  if (!db.prepare("SELECT 1 FROM ws_integration_setup WHERE key = 'migration_uc08_lots_v3'").get()) {
    db.prepare("UPDATE items SET tracking = 'lot' WHERE no IN ('PRO-1101', 'ORT-2102') AND tracking = 'none'").run();
    db.prepare("INSERT INTO ws_integration_setup VALUES ('migration_uc08_lots_v3', ?)").run(new Date().toISOString());
  }
  // Barcodes (EAN-13 style, made up) for every item.
  const addRef = db.prepare('INSERT OR IGNORE INTO item_references (reference_no, item_no) VALUES (?, ?)');
  db.prepare('SELECT no FROM items ORDER BY no').all().forEach(({ no }) => addRef.run(barcodeFor(no), no));

  // ---- Jakob's EMR API spec (1.12.2026) ----
  const custCols = db.prepare('PRAGMA table_info(customers)').all().map((c) => c.name);
  for (const [col, def] of [['customer_type', "TEXT NOT NULL DEFAULT 'Patient'"], ['clinic_no', 'TEXT'], ['post_code', 'TEXT'], ['city', 'TEXT'],
    ['cust_price_group', 'TEXT'], ['blocked', 'INTEGER NOT NULL DEFAULT 0'], ['needs_approval', 'INTEGER NOT NULL DEFAULT 0'],
    ['transferred_copayment', 'INTEGER NOT NULL DEFAULT 0'], ['modified_at', 'TEXT']]) {
    if (!custCols.includes(col)) db.exec(`ALTER TABLE customers ADD COLUMN ${col} ${def}`);
  }
  const ts0 = new Date().toISOString();
  const addPayer = db.prepare(
    `INSERT OR IGNORE INTO customers (no, external_id, name, address, created_at, customer_type, clinic_no, post_code, city, cust_price_group, modified_at)
     VALUES (?, ?, ?, ?, ?, 'Payer', 'ALL', ?, ?, ?, ?)`,
  );
  for (const [no, name, address, postCode, city, group] of PAYERS) addPayer.run(no, `payer:${no}`, name, address, ts0, postCode, city, group, ts0);

  const jobCols2 = db.prepare('PRAGMA table_info(jobs)').all().map((c) => c.name);
  for (const [col, def] of [['resource_no', 'TEXT'], ['starting_date', 'TEXT'], ['ending_date', 'TEXT'], ['job_total_price', 'REAL'],
    ['job_type', 'TEXT'], ['warranty', 'INTEGER NOT NULL DEFAULT 0'], ['customer_approver', 'TEXT'], ['referral_no', 'TEXT'],
    ['client_json', 'TEXT'], ['api', "TEXT NOT NULL DEFAULT 'v1'"]]) {
    if (!jobCols2.includes(col)) db.exec(`ALTER TABLE jobs ADD COLUMN ${col} ${def}`);
  }
  const invCols = db.prepare('PRAGMA table_info(sales_invoices)').all().map((c) => c.name);
  for (const [col, def] of [['kind', 'TEXT'], ['bill_to_name', 'TEXT'], ['bill_to_address', 'TEXT'], ['paid_amount', 'REAL NOT NULL DEFAULT 0']]) {
    if (!invCols.includes(col)) db.exec(`ALTER TABLE sales_invoices ADD COLUMN ${col} ${def}`);
  }
  db.exec(`
    -- Reimbursement codes (HCPCS) as BC items of their own category: what the EMR bills. Not stocked, not purchased.
    CREATE TABLE IF NOT EXISTS reimbursement_codes (
      code TEXT PRIMARY KEY, description TEXT NOT NULL, item_cat_code TEXT NOT NULL, item_cat_description TEXT NOT NULL,
      parent_cat_code TEXT NOT NULL, parent_cat_description TEXT NOT NULL, base_price REAL NOT NULL,
      copayment_code INTEGER NOT NULL DEFAULT 0, modified_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS sales_prices (
      item_no TEXT NOT NULL, sales_code TEXT NOT NULL, base_unit_price REAL NOT NULL, starting_date TEXT, ending_date TEXT,
      PRIMARY KEY (item_no, sales_code)
    );
    CREATE TABLE IF NOT EXISTS resources (
      no TEXT PRIMARY KEY, name TEXT NOT NULL, base_uom TEXT NOT NULL, blocked INTEGER NOT NULL DEFAULT 0, unit_price REAL NOT NULL,
      modified_at TEXT NOT NULL
    );
    -- AddJobReimbursement: every call is kept as sent (quantity is a change, + or -); the job's lines are their sum.
    CREATE TABLE IF NOT EXISTS job_reimbursement_entries (
      id INTEGER PRIMARY KEY AUTOINCREMENT, job_no TEXT NOT NULL REFERENCES jobs(no), type TEXT NOT NULL, code TEXT NOT NULL,
      description TEXT, planning_date TEXT, qty_delta REAL NOT NULL, unit_price REAL NOT NULL, override_price INTEGER NOT NULL,
      external_id TEXT UNIQUE, created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS customer_payments (
      id INTEGER PRIMARY KEY AUTOINCREMENT, external_invoice_no TEXT NOT NULL, customer_no TEXT NOT NULL, job_no TEXT,
      amount REAL NOT NULL, payment_date TEXT NOT NULL, payment_batch_no TEXT, invoice_batch_no TEXT, payment_method TEXT NOT NULL,
      external_id TEXT UNIQUE, created_at TEXT NOT NULL
    );
  `);
  // Reimbursement codes from the HCPCS codes BC's items and catalog carry, at the item's sales price, plus a co-payment item.
  const addCode = db.prepare(
    `INSERT OR IGNORE INTO reimbursement_codes (code, description, item_cat_code, item_cat_description, parent_cat_code, parent_cat_description, base_price, copayment_code, modified_at)
     VALUES (?, ?, ?, ?, 'HCPCS', 'HCPCS reimbursement codes', ?, 0, ?)`,
  );
  const codeRows = [
    ...db.prepare('SELECT hcpcs, description, order_type, unit_price FROM items WHERE hcpcs IS NOT NULL').all(),
    ...db.prepare('SELECT hcpcs, description, order_type, ROUND(unit_cost / 0.55, 2) AS unit_price FROM catalog_items WHERE hcpcs IS NOT NULL').all(),
  ];
  for (const r of codeRows) {
    addCode.run(r.hcpcs, r.description, r.order_type === 'prosthesis' ? 'L-PROS' : 'L-ORTH',
      r.order_type === 'prosthesis' ? 'Prosthetic L-codes' : 'Orthotic L-codes', r.unit_price, ts0);
  }
  db.prepare(
    `INSERT OR IGNORE INTO reimbursement_codes VALUES ('COPAY', 'Patient co-payment', 'COPAY', 'Co-payments', 'COPAY', 'Co-payments', 0, 1, ?)`,
  ).run(ts0);
  const addPrice = db.prepare('INSERT OR IGNORE INTO sales_prices (item_no, sales_code, base_unit_price, starting_date) VALUES (?, ?, ?, ?)');
  for (const r of db.prepare("SELECT * FROM reimbursement_codes WHERE code != 'COPAY'").all()) {
    for (const [group, factor] of Object.entries(PRICE_GROUPS)) addPrice.run(r.code, group, Math.round(r.base_price * factor * 100) / 100, '2026-01-01');
  }
  const addRes = db.prepare('INSERT OR IGNORE INTO resources VALUES (?, ?, ?, 0, ?, ?)');
  for (const [no, name, uom, price] of RESOURCES) addRes.run(no, name, uom, price, ts0);

  // Planning defaults from the starting stock: reorder at a quarter of it, order it back up to the starting level.
  const start = new Map(ITEMS.map((i) => [i[0], i[7]]));
  for (const { no } of db.prepare('SELECT no FROM items WHERE reorder_point IS NULL').all()) {
    const qty = start.get(no) ?? 10;
    db.prepare('UPDATE items SET reorder_point = ?, reorder_qty = ? WHERE no = ?').run(Math.max(1, Math.ceil(qty / 4)), qty, no);
  }
  return db;
}
