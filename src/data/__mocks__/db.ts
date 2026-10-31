// Test stand-in for ../db: runs the real migrations and repository SQL against Node's
// built-in SQLite (expo-sqlite only exists on a phone). Use with jest.mock('../db').
const { DatabaseSync } = require('node:sqlite');

const args = (params: unknown[]) => (Array.isArray(params[0]) ? params[0] : params);
let sqlite = new DatabaseSync(':memory:');
const phones = new Map<string, unknown>();

export const db = {
  /** Fresh empty database; call in beforeEach. */
  reset: () => {
    phones.clear();
    sqlite = new DatabaseSync(':memory:');
  },
  /** Switches to another phone's database (empty on first use), for two-phone sync tests. */
  use: (phone: string) => {
    if (!phones.has(phone)) phones.set(phone, new DatabaseSync(':memory:'));
    sqlite = phones.get(phone);
  },
  execAsync: async (sql: string) => sqlite.exec(sql),
  runAsync: async (sql: string, ...p: unknown[]) => sqlite.prepare(sql).run(...args(p)),
  getFirstAsync: async (sql: string, ...p: unknown[]) => sqlite.prepare(sql).get(...args(p)) ?? null,
  getAllAsync: async (sql: string, ...p: unknown[]) => sqlite.prepare(sql).all(...args(p)),
  withExclusiveTransactionAsync: async (task: (tx: unknown) => Promise<void>) => {
    sqlite.exec('BEGIN');
    try {
      await task(db);
      sqlite.exec('COMMIT');
    } catch (e) {
      sqlite.exec('ROLLBACK');
      throw e;
    }
  },
};
