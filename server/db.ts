import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { memberNameKey } from "../shared/names.ts";

/** Column definitions of `expenses`, shared with the CHECK-constraint migration that rebuilds it. */
const EXPENSES_DEFINITION = `(
  id           INTEGER PRIMARY KEY,
  group_id     TEXT NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
  description  TEXT NOT NULL,
  category     TEXT, -- CategoryId, or NULL for payments and expenses entered before categories
  amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
  paid_by      INTEGER NOT NULL REFERENCES members(id),
  split_mode   TEXT NOT NULL CHECK (split_mode IN ('equal', 'exact', 'percent', 'shares')),
  is_payment   INTEGER NOT NULL DEFAULT 0,
  version      INTEGER NOT NULL DEFAULT 1,
  created_at   TEXT NOT NULL,
  updated_at   TEXT NOT NULL,
  deleted_at   TEXT
)`;
const EXPENSES_COLUMNS =
  "id, group_id, description, amount_cents, paid_by, split_mode, is_payment, version, created_at, updated_at, deleted_at";
const EXPENSES_INDEX = "CREATE INDEX IF NOT EXISTS expenses_group ON expenses(group_id) WHERE deleted_at IS NULL;";

const SCHEMA = `
CREATE TABLE IF NOT EXISTS groups (
  id         TEXT PRIMARY KEY,
  name       TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS members (
  id          INTEGER PRIMARY KEY,
  group_id    TEXT NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
  name        TEXT NOT NULL,
  name_key    TEXT NOT NULL, -- memberNameKey(name): Unicode-normalized, lowercased (SQLite NOCASE is ASCII-only)
  emoji       TEXT, -- profile picture: one emoji, or NULL
  transfer_methods TEXT, -- JSON array of { method, detail }: how to pay this member, or NULL
  created_at  TEXT NOT NULL,
  archived_at TEXT
);

CREATE TABLE IF NOT EXISTS expenses ${EXPENSES_DEFINITION};
${EXPENSES_INDEX}

-- Current split of each expense. input_value keeps what the user typed (cents, basis
-- points, or share weight) so edits round-trip; amount_cents is the resolved share used for balances.
CREATE TABLE IF NOT EXISTS expense_splits (
  expense_id   INTEGER NOT NULL REFERENCES expenses(id) ON DELETE CASCADE,
  member_id    INTEGER NOT NULL REFERENCES members(id),
  input_value  INTEGER,
  amount_cents INTEGER NOT NULL CHECK (amount_cents >= 0),
  PRIMARY KEY (expense_id, member_id)
);

-- Shared cash box (公積金): money in and out, not attributed to any member and never part of balances.
CREATE TABLE IF NOT EXISTS pool_entries (
  id           INTEGER PRIMARY KEY,
  group_id     TEXT NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
  kind         TEXT NOT NULL CHECK (kind IN ('in', 'out')),
  amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
  note         TEXT NOT NULL DEFAULT '',
  created_at   TEXT NOT NULL,
  deleted_at   TEXT
);

-- Append-only audit trail: one immutable snapshot per expense version.
CREATE TABLE IF NOT EXISTS expense_revisions (
  expense_id INTEGER NOT NULL REFERENCES expenses(id) ON DELETE CASCADE,
  version    INTEGER NOT NULL,
  action     TEXT NOT NULL CHECK (action IN ('create', 'update', 'delete')),
  snapshot   TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (expense_id, version)
);
`;

export type Db = DatabaseSync;

export function openDb(path: string): Db {
  if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;");
  db.exec(SCHEMA);
  migrate(db);
  // Names are unique among active members only; archived names can be reused.
  db.exec(
    "CREATE UNIQUE INDEX IF NOT EXISTS members_active_name_key ON members(group_id, name_key) WHERE archived_at IS NULL",
  );
  return db;
}

/** Upgrade databases created by earlier versions in place. */
function migrate(db: Db): void {
  addMemberNameKey(db);
  addMemberEmoji(db);
  addMemberTransferMethods(db);
  allowSharesSplitMode(db);
  addExpenseCategory(db);
}

function addExpenseCategory(db: Db): void {
  const columns = db.prepare("PRAGMA table_info(expenses)").all() as { name: string }[];
  if (!columns.some((c) => c.name === "category")) db.exec("ALTER TABLE expenses ADD COLUMN category TEXT");
}

function addMemberTransferMethods(db: Db): void {
  const columns = db.prepare("PRAGMA table_info(members)").all() as { name: string }[];
  if (!columns.some((c) => c.name === "transfer_methods")) db.exec("ALTER TABLE members ADD COLUMN transfer_methods TEXT");
}

function addMemberEmoji(db: Db): void {
  const columns = db.prepare("PRAGMA table_info(members)").all() as { name: string }[];
  if (!columns.some((c) => c.name === "emoji")) db.exec("ALTER TABLE members ADD COLUMN emoji TEXT");
}

function addMemberNameKey(db: Db): void {
  const columns = db.prepare("PRAGMA table_info(members)").all() as { name: string }[];
  if (columns.some((c) => c.name === "name_key")) return;
  transaction(db, () => {
    db.exec("DROP INDEX IF EXISTS members_active_name");
    db.exec("ALTER TABLE members ADD COLUMN name_key TEXT NOT NULL DEFAULT ''");
    const update = db.prepare("UPDATE members SET name_key = ? WHERE id = ?");
    for (const m of db.prepare("SELECT id, name FROM members").all() as { id: number; name: string }[]) {
      update.run(memberNameKey(m.name), m.id);
    }
  });
}

/**
 * SQLite cannot alter a CHECK constraint, so older databases get `expenses` rebuilt with
 * 'shares' allowed (https://www.sqlite.org/lang_altertable.html#otheralter). Foreign keys must be
 * off while the old table is dropped: with them on, ON DELETE CASCADE would wipe every split and
 * revision. The pragma is a no-op inside a transaction, so it wraps the transaction.
 */
function allowSharesSplitMode(db: Db): void {
  const { sql } = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'expenses'").get() as {
    sql: string;
  };
  if (sql.includes("'shares'")) return;
  db.exec("PRAGMA foreign_keys = OFF");
  try {
    transaction(db, () => {
      db.exec(`CREATE TABLE expenses_new ${EXPENSES_DEFINITION}`);
      db.exec(`INSERT INTO expenses_new (${EXPENSES_COLUMNS}) SELECT ${EXPENSES_COLUMNS} FROM expenses`);
      db.exec("DROP TABLE expenses");
      db.exec("ALTER TABLE expenses_new RENAME TO expenses");
      db.exec(EXPENSES_INDEX);
      if (db.prepare("PRAGMA foreign_key_check").all().length > 0) {
        throw new Error("expenses migration left dangling foreign keys");
      }
    });
  } finally {
    db.exec("PRAGMA foreign_keys = ON");
  }
}

/** Run `fn` atomically. node:sqlite is synchronous, so no other request can interleave. */
export function transaction<T>(db: Db, fn: () => T): T {
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = fn();
    db.exec("COMMIT");
    return result;
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
}
