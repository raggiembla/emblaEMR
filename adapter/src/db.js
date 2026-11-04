import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));

export const DB_PATH = process.env.ADAPTER_DB ?? path.join(here, '..', 'data', 'adapter.db');
export const SOURCE_TYPE = 'CLINICBUDDY';

// ClinicBuddy's codes go to BC as they are, with this source type; BC's Mapping Setup resolves them (ADR-0001 rev. 2).
// Nothing here maps codes, so rebuilding this store never loses business configuration.

export function openDb() {
  const db = new DatabaseSync(DB_PATH);
  db.exec('PRAGMA journal_mode = WAL');
  db.exec(`
    CREATE TABLE IF NOT EXISTS state (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    -- What the adapter needs to remember about a ClinicBuddy case: no personal data.
    CREATE TABLE IF NOT EXISTS cb_cases (case_id TEXT PRIMARY KEY, patient_id TEXT NOT NULL, clinic TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS links (
      entity TEXT NOT NULL, cb_id TEXT NOT NULL, bc_no TEXT NOT NULL, linked_at TEXT NOT NULL, PRIMARY KEY (entity, cb_id)
    );
    CREATE TABLE IF NOT EXISTS messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT, case_id TEXT NOT NULL, kind TEXT NOT NULL, payload TEXT NOT NULL,
      status TEXT NOT NULL, -- pending | parked (waiting for Mapping Setup in BC) | sent | dead
      attempts INTEGER NOT NULL DEFAULT 0, next_attempt_at TEXT NOT NULL,
      last_error TEXT, result TEXT, source_seq INTEGER, created_at TEXT NOT NULL, sent_at TEXT
    );
    CREATE INDEX IF NOT EXISTS messages_case ON messages (case_id, id);
    CREATE INDEX IF NOT EXISTS messages_status ON messages (status, next_attempt_at);
  `);
  return db;
}
