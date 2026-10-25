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
  `);

  if (!db.prepare('SELECT COUNT(*) AS n FROM items').get().n) {
    const item = db.prepare('INSERT INTO items VALUES (?, ?, ?, ?, ?, ?, ?)');
    const stock = db.prepare("INSERT INTO item_stock VALUES (?, 'MAIN', ?)");
    for (const [no, desc, cat, type, hcpcs, price, tracking, qty] of ITEMS) {
      item.run(no, desc, cat, type, hcpcs, price, tracking);
      stock.run(no, qty);
    }
    db.prepare("INSERT INTO ws_integration_setup VALUES ('job_template', 'OP-CLINIC')").run();
  }
  return db;
}
