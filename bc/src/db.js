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

export function openDb() {
  const db = new DatabaseSync(DB_PATH);
  db.exec('PRAGMA journal_mode = WAL');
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
  // Planning defaults from the starting stock: reorder at a quarter of it, order it back up to the starting level.
  const start = new Map(ITEMS.map((i) => [i[0], i[7]]));
  for (const { no } of db.prepare('SELECT no FROM items WHERE reorder_point IS NULL').all()) {
    const qty = start.get(no) ?? 10;
    db.prepare('UPDATE items SET reorder_point = ?, reorder_qty = ? WHERE no = ?').run(Math.max(1, Math.ceil(qty / 4)), qty, no);
  }
  return db;
}
