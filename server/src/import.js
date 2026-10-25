// Loads Synthea CSV exports into one SQLite database per region (data/us, data/eu, data/au).
// Each patient is assigned to a clinic (tenant), and the patient and all their records go only to that
// clinic's region. Reference data without PHI (payers, organizations, providers) goes to every region.
//
// Synthea generates Massachusetts patients. For the exercise, some are assigned to the EU and AU clinics.
//
// Re-running replaces the Synthea tables only; data the app owns (orders etc., see schema.js) is kept.
// Orders from the single pre-phase-4 database (data/emr.db) are copied to their patient's region.
// Usage: npm run import [-- <csv dir> ...]   (default: every <SYNTHEA_DIR>/output*/csv)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { parse } from 'csv-parse/sync';
import { REGIONS, TENANTS } from '../../shared/config.js';
import { LEGACY_DB_PATH, dbPathFor, openDb } from './db.js';
import { migrate } from './schema.js';
import { OP_CODES } from './op.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const SYNTHEA_DIR = process.env.SYNTHEA_DIR ?? path.join(here, '..', '..', '..', 'synthea');

const TABLES = [
  'patients', 'encounters', 'conditions', 'procedures', 'observations',
  'payers', 'organizations', 'providers', 'devices', 'medications', 'allergies', 'immunizations',
];

function sourceDirs() {
  const args = process.argv.slice(2);
  if (args.length) return args;
  return fs.readdirSync(SYNTHEA_DIR)
    .filter((d) => d.startsWith('output'))
    .map((d) => path.join(SYNTHEA_DIR, d, 'csv'))
    .filter((d) => fs.existsSync(d));
}

const dirs = sourceDirs();
if (!dirs.length) {
  console.error(`No Synthea csv folders found under ${SYNTHEA_DIR}`);
  process.exit(1);
}

const cache = new Map();
function rowsOf(table) {
  if (!cache.has(table)) {
    cache.set(table, dirs.flatMap((dir) => {
      const file = path.join(dir, `${table}.csv`);
      return fs.existsSync(file) ? parse(fs.readFileSync(file, 'utf8'), { columns: true, skip_empty_lines: true }) : [];
    }));
  }
  return cache.get(table);
}

// ---- Assign patients to clinics: round-robin, O&P patients first so every clinic gets some ----

const patients = [...new Map(rowsOf('patients').map((p) => [p.Id, p])).values()].sort((a, b) => a.Id.localeCompare(b.Id));
const opIds = new Set(
  [...rowsOf('conditions'), ...rowsOf('procedures')].filter((r) => OP_CODES.includes(r.CODE)).map((r) => r.PATIENT),
);
const ordered = [...patients.filter((p) => opIds.has(p.Id)), ...patients.filter((p) => !opIds.has(p.Id))];
const tenantOf = new Map(ordered.map((p, i) => [p.Id, TENANTS[i % TENANTS.length]]));

// ---- One database per region ----

const q = (name) => `"${name}"`;

for (const region of Object.keys(REGIONS)) {
  const db = openDb(region);
  migrate(db);
  const inRegion = (patientId) => tenantOf.get(patientId)?.region === region;
  const counts = [];

  for (const table of TABLES) {
    const all = rowsOf(table);
    db.exec(`DROP TABLE IF EXISTS ${table}`);
    if (!all.length) continue;
    const columns = Object.keys(all[0]);
    const isPatients = table === 'patients';
    const perPatient = columns.includes('PATIENT');
    const rows = isPatients ? all.filter((r) => inRegion(r.Id)) : perPatient ? all.filter((r) => inRegion(r.PATIENT)) : all;

    const allColumns = isPatients ? [...columns, 'TENANT'] : columns;
    const defs = allColumns.map((c) => (c === 'Id' ? `${q(c)} TEXT PRIMARY KEY` : `${q(c)} TEXT`));
    db.exec(`CREATE TABLE ${table} (${defs.join(', ')})`);
    const insert = db.prepare(
      `INSERT OR IGNORE INTO ${table} (${allColumns.map(q).join(', ')}) VALUES (${allColumns.map(() => '?').join(', ')})`,
    );
    db.exec('BEGIN');
    let n = 0;
    for (const row of rows) {
      const values = columns.map((c) => row[c] ?? '');
      n += insert.run(...(isPatients ? [...values, tenantOf.get(row.Id).id] : values)).changes;
    }
    db.exec('COMMIT');
    for (const col of ['PATIENT', 'ENCOUNTER', 'CODE', 'TENANT']) {
      if (allColumns.includes(col)) db.exec(`CREATE INDEX idx_${table}_${col.toLowerCase()} ON ${table}(${q(col)})`);
    }
    counts.push(`${table} ${n}`);
  }

  console.log(`\n${REGIONS[region].name} → ${dbPathFor(region)}`);
  for (const t of TENANTS.filter((x) => x.region === region)) {
    console.log(`  ${t.name}: ${patients.filter((p) => tenantOf.get(p.Id) === t).length} patients`);
  }
  console.log(`  ${counts.join(' · ')}`);
  migrateLegacyOrders(db, inRegion);
  db.close();
}

console.log(`\nImported from ${dirs.length} folder(s).`);

/** Copies orders (and everything hanging off them) from the pre-phase-4 database to the patient's region. */
function migrateLegacyOrders(db, inRegion) {
  if (!fs.existsSync(LEGACY_DB_PATH)) return;
  const legacy = new DatabaseSync(LEGACY_DB_PATH, { readOnly: true });
  const has = (t) => legacy.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(t);
  if (!has('orders')) return legacy.close();

  const orders = legacy.prepare('SELECT * FROM orders').all().filter((o) => inRegion(o.patient_id));
  const copy = (table, rows) => {
    if (!rows.length) return;
    const cols = Object.keys(rows[0]);
    const insert = db.prepare(`INSERT OR IGNORE INTO ${table} (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`);
    for (const r of rows) insert.run(...cols.map((c) => r[c]));
  };
  const byOrder = (table) => (has(table)
    ? orders.flatMap((o) => legacy.prepare(`SELECT * FROM ${table} WHERE order_id = ?`).all(o.id))
    : []);

  db.exec('BEGIN');
  if (has('catalog_items')) copy('catalog_items', legacy.prepare('SELECT * FROM catalog_items').all());
  copy('orders', orders.map((o) => ({ ...o, tenant_id: tenantOf.get(o.patient_id).id })));
  for (const table of ['order_items', 'order_measurements', 'order_events', 'integration_outbox']) copy(table, byOrder(table));
  if (has('bc_links')) {
    const ids = new Set(orders.flatMap((o) => [o.id, o.patient_id]));
    copy('bc_links', legacy.prepare('SELECT * FROM bc_links').all().filter((l) => ids.has(l.local_id)));
  }
  db.exec('COMMIT');
  legacy.close();
  if (orders.length) console.log(`  Carried over ${orders.length} order(s) from ${LEGACY_DB_PATH}`);
}
