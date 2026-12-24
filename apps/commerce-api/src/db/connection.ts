/** better-sqlite3 connection with the PRAGMAs from docs/DB_DESIGN.md §5. */
import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { assertSqliteVersion, migrate } from './schema.js';

export type DB = Database.Database;

export interface OpenOptions {
  /** Apply pending migrations (default true). */
  migrate?: boolean;
}

export function applyPragmas(db: DB): void {
  db.pragma('journal_mode = WAL'); // readers never block the single writer (no-op for :memory:)
  db.pragma('synchronous = FULL'); // committed orders survive power loss
  db.pragma('foreign_keys = ON'); // OFF by default in SQLite; must be set per connection
  db.pragma('busy_timeout = 5000');
  db.pragma('temp_store = MEMORY');
  db.pragma('cache_size = -16000'); // ~16 MB page cache
}

/** Opens (creating the parent directory if needed), configures, version-checks and migrates the database. */
export function openDatabase(file: string, opts: OpenOptions = {}): DB {
  if (file !== ':memory:') fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
  const db = new Database(file);
  try {
    applyPragmas(db);
    assertSqliteVersion(db);
    if (opts.migrate !== false) migrate(db);
    return db;
  } catch (err) {
    db.close();
    throw err;
  }
}
