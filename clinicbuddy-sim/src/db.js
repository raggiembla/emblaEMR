import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));

export const DB_PATH = process.env.CB_DB ?? path.join(here, '..', 'data', 'clinicbuddy.db');

// Everything here is made up. The data model is deliberately NOT Business Central's: ClinicBuddy has its own
// patient ids, article codes, payer codes and clinic codes, and keeps clinical free text on the case.
// Bridging that gap is the adapter's job.

// patient id, first name, last name, personnummer (fake: the T suffix can never match a real person), street, postcode, city, country, phone
const PATIENTS = [
  ['P-1001', 'Astrid', 'Lindqvist', '19580412-T013', 'Götgatan 14', '118 46', 'Stockholm', 'SE', '+46 70 000 0101'],
  ['P-1002', 'Johan', 'Berglund', '19720930-T028', 'Hornsgatan 88', '118 21', 'Stockholm', 'SE', '+46 70 000 0102'],
  ['P-1003', 'Maja', 'Holm', '19891117-T034', 'Kungsgatan 3', '411 19', 'Göteborg', 'SE', '+46 70 000 0103'],
  ['P-1004', 'Erik', 'Nyström', '19450203-T041', 'Linnégatan 21', '413 04', 'Göteborg', 'SE', '+46 70 000 0104'],
  ['P-1005', 'Ingrid', 'Solberg', '19630825-T057', 'Bogstadveien 40', '0366', 'Oslo', 'NO', '+47 400 00 105'],
  ['P-1006', 'Lars', 'Dahl', '19910614-T062', 'Thorvald Meyers gate 7', '0555', 'Oslo', 'NO', '+47 400 00 106'],
];

// ClinicBuddy's own article codes. Most map to a BC item; CB-KOM-20 deliberately has no mapping.
const ARTICLES = [
  ['CB-UB-301', 'Underbensprotes, formgjuten hylsa', 1, 42000],
  ['CB-LIN-10', 'Silikonliner', 0, 16500],
  ['CB-FOT-55', 'Kolfiberfot, energilagrande', 1, 39000],
  ['CB-KNA-90', 'Mikroprocessorknä', 1, 285000],
  ['CB-AFO-12', 'Fotledsortos, individuellt tillverkad', 0, 13500],
  ['CB-AFO-02', 'Fotledsortos, prefabricerad', 0, 2800],
  ['CB-INL-01', 'Inlägg, formgjutet', 0, 4200],
  ['CB-KOM-20', 'Kompressionsstrumpa', 0, 650],
];

export const CLINICS = { 'STO-01': 'Stockholm Södermalm', 'GBG-01': 'Göteborg Centrum', 'OSL-01': 'Oslo Majorstuen' };
export const PAYERS = { 'REG-STHLM': 'Region Stockholm', 'REG-VGR': 'Västra Götalandsregionen', HELFO: 'HELFO (Norway)' };

export function openDb() {
  const db = new DatabaseSync(DB_PATH);
  db.exec('PRAGMA journal_mode = WAL');
  db.exec(`
    CREATE TABLE IF NOT EXISTS patients (
      patient_id TEXT PRIMARY KEY, first_name TEXT NOT NULL, last_name TEXT NOT NULL, personnummer TEXT NOT NULL,
      street TEXT, postcode TEXT, city TEXT, country TEXT NOT NULL, phone TEXT, created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS articles (
      article_code TEXT PRIMARY KEY, name TEXT NOT NULL, serial INTEGER NOT NULL, price REAL NOT NULL,
      in_stock INTEGER, synced_at TEXT
    );
    CREATE TABLE IF NOT EXISTS cases (
      case_id TEXT PRIMARY KEY, patient_id TEXT NOT NULL REFERENCES patients(patient_id), clinic TEXT NOT NULL,
      description TEXT, status TEXT NOT NULL, opened_at TEXT NOT NULL, closed_at TEXT
    );
    CREATE TABLE IF NOT EXISTS deliveries (
      delivery_id TEXT PRIMARY KEY, case_id TEXT NOT NULL REFERENCES cases(case_id),
      article_code TEXT NOT NULL REFERENCES articles(article_code), qty INTEGER NOT NULL, serial_no TEXT, delivered_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS charges (
      charge_id TEXT PRIMARY KEY, case_id TEXT NOT NULL REFERENCES cases(case_id), kind TEXT NOT NULL,
      payer_code TEXT, amount REAL NOT NULL, created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS events (
      seq INTEGER PRIMARY KEY AUTOINCREMENT, type TEXT NOT NULL, entity_id TEXT NOT NULL, occurred_at TEXT NOT NULL, data TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS counters (name TEXT PRIMARY KEY, value INTEGER NOT NULL);
  `);

  if (!db.prepare('SELECT COUNT(*) AS n FROM patients').get().n) {
    const ts = new Date().toISOString();
    const p = db.prepare('INSERT INTO patients VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
    for (const row of PATIENTS) p.run(...row, ts);
    const a = db.prepare('INSERT INTO articles (article_code, name, serial, price) VALUES (?, ?, ?, ?)');
    for (const row of ARTICLES) a.run(...row);
  }
  return db;
}
