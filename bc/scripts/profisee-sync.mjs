// Mirrors a slice of Profisee's clinic item list (Embla's test APIM) into the simulated BC's catalog.
// Read-only GETs, a few pages at a time: it is Embla's shared test environment, and the list has ~1M rows.
//
//   node bc/scripts/profisee-sync.mjs                     pages 1-2 of 500 rows
//   node bc/scripts/profisee-sync.mjs --pages 1-2,1000,2000-2001 --size 500
//   node bc/scripts/profisee-sync.mjs --clear             remove all Profisee rows (not ones already made into BC items)
//
// Key: env PROFISEE_APIM_KEY, else ~/.embla/apim-test-key.txt. URL: env PROFISEE_URL, else ~/.embla/profisee-url.txt
// (Embla's internal endpoint; neither belongs in this public repo).
// Company data: it lands in bc/data/bc.db (git-ignored). Never run this on the public demo (Render).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDb } from '../src/db.js';

const fromHome = (file) => { const p = path.join(os.homedir(), '.embla', file); return fs.existsSync(p) ? fs.readFileSync(p, 'utf8').trim() : null; };
const URL_BASE = process.env.PROFISEE_URL ?? fromHome('profisee-url.txt');
if (!URL_BASE) { console.error('No URL: set PROFISEE_URL or put it in ~/.embla/profisee-url.txt'); process.exit(1); }
// Vendor names the API does not carry (it has codes only); known from the Purchase Module's screens.
const VENDOR_NAMES = { 'IC001000-USD': 'Ossur Americas Inc' };
// Fixed demo rates to USD (the simulated BC's currency). Rows in other currencies are kept raw but not offered.
const TO_USD = { USD: 1, EUR: 1.08, GBP: 1.27, SEK: 0.095, NOK: 0.093, DKK: 0.145, ISK: 0.0072, AUD: 0.65, NZD: 0.6, CAD: 0.73, CHF: 1.13 };

const args = process.argv.slice(2);
const opt = (name, dflt) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : dflt; };
const db = openDb();
// The BC server writes to the same database (job queue, restarts): wait for its locks instead of failing.
db.exec('PRAGMA busy_timeout = 15000');

if (args.includes('--clear')) {
  const n = db.prepare("DELETE FROM catalog_items WHERE source = 'profisee' AND item_no IS NULL").run().changes;
  db.prepare('DELETE FROM profisee_items').run();
  console.log(`Removed ${n} Profisee catalog items and the raw mirror.`);
  process.exit(0);
}

function readKey() {
  const k = process.env.PROFISEE_APIM_KEY ?? fromHome('apim-test-key.txt');
  if (k) return k.trim();
  console.error('No key: set PROFISEE_APIM_KEY or put it in ~/.embla/apim-test-key.txt');
  process.exit(1);
}

function pageList(spec) {
  return spec.split(',').flatMap((part) => {
    const [a, b] = part.split('-').map(Number);
    return Array.from({ length: (b || a) - a + 1 }, (_, i) => a + i);
  });
}

const key = readKey();
const size = Number(opt('size', 500));
const pages = pageList(opt('pages', '1-2'));
// --company 334: keep only that company's rows (the first part of code). 334 = Össur Americas (US clinics, USD),
// pages 1783-2017 at size 500 (found 2.12.2026; the list is sorted by code).
const company = opt('company', null);
const ts = new Date().toISOString();

const saveRaw = db.prepare(
  'INSERT INTO profisee_items (code, data, page, synced_at) VALUES (?, ?, ?, ?) ON CONFLICT (code) DO UPDATE SET data = excluded.data, page = excluded.page, synced_at = excluded.synced_at',
);
const saveCatalog = db.prepare(
  `INSERT INTO catalog_items (entry_no, vendor_item_no, description, vendor, manufacturer, item_category, order_type, hcpcs, unit_cost, tracking, item_no,
                              source, currency, vendor_unit_cost, uom, profisee_code)
   VALUES (?, ?, ?, ?, NULL, ?, 'supply', NULL, ?, 'none', NULL, 'profisee', ?, ?, ?, ?)
   ON CONFLICT (entry_no) DO UPDATE SET vendor_item_no = excluded.vendor_item_no, description = excluded.description, vendor = excluded.vendor,
     item_category = excluded.item_category, unit_cost = excluded.unit_cost, currency = excluded.currency,
     vendor_unit_cost = excluded.vendor_unit_cost, uom = excluded.uom`,
);

const stats = { rows: 0, catalog: 0, noName: 0, noPrice: 0, otherCurrency: 0 };
for (const page of pages) {
  const res = await fetch(`${URL_BASE}?PageNumber=${page}&PageSize=${size}`, { headers: { 'Ocp-Apim-Subscription-Key': key } });
  if (!res.ok) { console.error(`Page ${page}: HTTP ${res.status}`); process.exitCode = 1; break; }
  const body = await res.json();
  db.exec('BEGIN');
  for (const r of body.data ?? []) {
    if (company && String(r.code).split('|')[0] !== company) continue;
    stats.rows++;
    saveRaw.run(String(r.code), JSON.stringify(r), `${page}/${size}`, ts);
    const name = r['vendor Item Name'];
    const price = r['unit Purchase Price - BU'];
    const currency = r['purchase Price Currency'];
    if (!name || !r['vendor Code']) { stats.noName++; continue; }
    if (price == null) { stats.noPrice++; continue; }
    if (!TO_USD[currency]) { stats.otherCurrency++; continue; }
    saveCatalog.run(`PF-${r.code}`, r['vendor Item Code'] ?? String(r.code), name, VENDOR_NAMES[r['vendor Code']] ?? String(r['vendor Code']),
      r['sub Category'] ?? 'Profisee item', Math.round(price * TO_USD[currency] * 100) / 100, currency, price,
      r['purchase Unit of Measure'] ?? r['base Unit of Measure'] ?? null, String(r.code));
    stats.catalog++;
  }
  db.exec('COMMIT');
  console.log(`Page ${page} (${size}/page of ${body.totalPages}, ${body.totalRecords} rows in Profisee): ${body.data?.length ?? 0} rows`);
  await new Promise((r) => setTimeout(r, 300));
}
console.log(`Raw rows saved: ${stats.rows}. Catalog items: ${stats.catalog}. Skipped: ${stats.noName} without name/vendor, ` +
  `${stats.noPrice} without price, ${stats.otherCurrency} in an unknown currency.`);
