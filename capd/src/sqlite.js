import { Database } from "bun:sqlite";
import { chmodSync, mkdirSync } from "node:fs";
import { join } from "node:path";

const dir = process.env.DATA_DIR || join(import.meta.dir, "..", "data");
mkdirSync(dir, { recursive: true, mode: 0o700 });
const path = join(dir, "cap.sqlite");
const sqlite = new Database(path, { create: true, strict: true });
chmodSync(path, 0o600);

// Only the key/value table from workers/migrations/0001_init.sql is needed.
// Bun keeps its own analytics backend.
sqlite.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA synchronous = NORMAL;
  CREATE TABLE IF NOT EXISTS kv (
    k TEXT NOT NULL,
    f TEXT NOT NULL DEFAULT '',
    t TEXT NOT NULL,
    v BLOB,
    exp INTEGER,
    PRIMARY KEY (k, f)
  ) WITHOUT ROWID;
  CREATE INDEX IF NOT EXISTS kv_exp ON kv (exp) WHERE exp IS NOT NULL;
`);

export function stmt(sql, ...args) {
  const query = sqlite.query(sql);
  return {
    first: () => query.get(...args),
    all: () => ({ results: query.all(...args) }),
    run: () => ({ meta: query.run(...args) }),
  };
}

// All statements run synchronously inside a single transaction, including
// batches that read a previous value before replacing it.
export const batch = sqlite.transaction((statements) =>
  statements.map((statement) => statement.all()),
);

export const close = () => sqlite.close();
