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
}
