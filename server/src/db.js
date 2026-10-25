import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));

export const DATA_DIR = process.env.EMR_DATA ?? path.join(here, '..', 'data');

/** Each region has its own database file: data/us/emr.db, data/eu/emr.db, data/au/emr.db. */
export const dbPathFor = (region) => path.join(DATA_DIR, region, 'emr.db');

/** The single database used before phase 4. Only read by the import, to carry its orders over. */
export const LEGACY_DB_PATH = path.join(DATA_DIR, 'emr.db');

export function openDb(region) {
  const file = dbPathFor(region);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL');
  return db;
}
