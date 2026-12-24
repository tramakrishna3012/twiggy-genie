/**
 * Prepared-statement cache: each SQL string is prepared once per connection and reused.
 * All SQL is static text with bound parameters; user or LLM input is never concatenated into SQL.
 */
import type Database from 'better-sqlite3';

const caches = new WeakMap<Database.Database, Map<string, Database.Statement>>();

export function stmt(db: Database.Database, sql: string): Database.Statement {
  let cache = caches.get(db);
  if (!cache) {
    cache = new Map();
    caches.set(db, cache);
  }
  let s = cache.get(sql);
  if (!s) {
    s = db.prepare(sql);
    cache.set(sql, s);
  }
  return s;
}

/** Typed single-row read. */
export function one<T>(db: Database.Database, sql: string, ...params: unknown[]): T | undefined {
  return stmt(db, sql).get(...params) as T | undefined;
}

/** Typed multi-row read. */
export function all<T>(db: Database.Database, sql: string, ...params: unknown[]): T[] {
  return stmt(db, sql).all(...params) as T[];
}

export function run(db: Database.Database, sql: string, ...params: unknown[]): Database.RunResult {
  return stmt(db, sql).run(...params);
}
