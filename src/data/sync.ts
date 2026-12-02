import { db } from './db';
import { notifyChange } from './events';

// The phone's side of cloud sync (accounts-security §4–5). The sync engine in src/cloud/ calls
// these; it never writes SQL itself. Rows travel as plain column → value objects.

export type SyncRow = Record<string, string | number | null>;

export type SyncTable = { name: string; key: string; columns: string[] };

const SHARED = ['user_id', 'created_at', 'updated_at', 'deleted_at'];

/**
 * Every synced table, parents first: a pushed payment's tracker is already in the cloud.
 * [HOOK] future <module>_details tables are added here (accounts-security §9).
 */
export const SYNC_TABLES: SyncTable[] = [
  {
    name: 'trackers',
    key: 'id',
    columns: ['id', 'module', 'name', 'amount_centavos', 'currency', 'due_date', 'recurrence', 'urgency',
      'notify', 'status', 'notes', ...SHARED],
  },
  {
    name: 'debt_details',
    key: 'tracker_id',
    columns: ['tracker_id', 'direction', 'debt_type', 'starting_balance_centavos', 'interest_rate',
      'interest_period', 'statement_cutoff_day', ...SHARED],
  },
  {
    name: 'payments',
    key: 'id',
    columns: ['id', 'tracker_id', 'kind', 'amount_centavos', 'paid_on', 'occurrence_due_date', 'note', ...SHARED],
  },
];

/** This account's changed rows. Rows of no account (guest) or another account are never pushed. */
export async function rowsToPush(table: SyncTable, userId: string): Promise<SyncRow[]> {
  return db.getAllAsync<SyncRow>(
    `SELECT ${table.columns.join(', ')} FROM ${table.name} WHERE needs_push = 1 AND user_id = ? ORDER BY updated_at`,
    [userId],
  );
}

/** Clears needs_push, except on rows changed again while the push was on its way. */
export async function markPushed(table: SyncTable, rows: SyncRow[]): Promise<void> {
  await db.withExclusiveTransactionAsync(async (tx) => {
    for (const row of rows) {
      await tx.runAsync(`UPDATE ${table.name} SET needs_push = 0 WHERE ${table.key} = ? AND updated_at = ?`, [
        row[table.key],
        row.updated_at,
      ]);
    }
  });
}

/**
 * Saves rows from the cloud. Latest change wins: a row is only overwritten by a newer updated_at,
 * so an unpushed newer edit on this phone survives. Returns how many rows changed.
 */
export async function applyPulled(table: SyncTable, rows: SyncRow[]): Promise<number> {
  const { name, key, columns } = table;
  const sql = `INSERT INTO ${name} (${columns.join(', ')}, needs_push) VALUES (${columns.map(() => '?').join(', ')}, 0)
    ON CONFLICT (${key}) DO UPDATE SET ${columns.map((c) => `${c} = excluded.${c}`).join(', ')}, needs_push = 0
    WHERE excluded.updated_at > ${name}.updated_at`;
  let changed = 0;
  await db.withExclusiveTransactionAsync(async (tx) => {
    for (const row of rows) {
      changed += (await tx.runAsync(sql, columns.map((c) => row[c] ?? null))).changes;
    }
  });
  return changed;
}

/**
 * The server time of the newest row received, or null before the first pull.
 * One cursor per phone, not per account: clearAllData() resets it on sign-out.
 */
export async function getLastPulledAt(): Promise<string | null> {
  return (await db.getFirstAsync<{ last_pulled_at: string | null }>('SELECT last_pulled_at FROM sync_state'))
    ?.last_pulled_at ?? null;
}

export async function setLastPulledAt(serverTime: string): Promise<void> {
  await db.runAsync('UPDATE sync_state SET last_pulled_at = ? WHERE id = 1', [serverTime]);
}

/** Rows of this account waiting to be pushed. */
export async function countWaiting(userId: string): Promise<number> {
  const counts = await Promise.all(
    SYNC_TABLES.map((t) =>
      db.getFirstAsync<{ n: number }>(`SELECT COUNT(*) AS n FROM ${t.name} WHERE needs_push = 1 AND user_id = ?`, [
        userId,
      ]),
    ),
  );
  return counts.reduce((sum, row) => sum + (row?.n ?? 0), 0);
}

/** Does this phone have trackers made as a guest (no account yet)? */
export async function hasGuestData(): Promise<boolean> {
  return (await db.getFirstAsync('SELECT 1 FROM trackers WHERE user_id IS NULL AND deleted_at IS NULL LIMIT 1')) != null;
}

/** Upgrade: hands every guest row to the account and queues it for the cloud, in one transaction. */
export async function adoptGuestData(userId: string): Promise<void> {
  await db.withExclusiveTransactionAsync(async (tx) => {
    for (const { name } of SYNC_TABLES) {
      await tx.runAsync(`UPDATE ${name} SET user_id = ?, needs_push = 1 WHERE user_id IS NULL`, [userId]);
    }
  });
}

/**
 * "Use account data only": removes this phone's guest data. Physically deleted, because guest
 * rows were never in the cloud, so there is no deletion to spread to other phones.
 */
export async function removeGuestData(): Promise<void> {
  await db.withExclusiveTransactionAsync(async (tx) => {
    for (const { name } of [...SYNC_TABLES].reverse()) {
      await tx.runAsync(`DELETE FROM ${name} WHERE user_id IS NULL`);
    }
  });
  notifyChange('sync');
}

/** Does this phone hold any account's rows? A guest phone never should (accounts-security §6). */
export async function hasAccountData(): Promise<boolean> {
  for (const { name } of SYNC_TABLES) {
    if (await db.getFirstAsync(`SELECT 1 FROM ${name} WHERE user_id IS NOT NULL LIMIT 1`)) return true;
  }
  return false;
}

/**
 * Sign out / delete account (accounts-security §6): empties every synced table and the reminder
 * bookkeeping and resets the pull cursor, in one transaction. Device preferences live in
 * AsyncStorage (src/lib/storage.ts) and are not touched.
 */
export async function clearAllData(): Promise<void> {
  await db.withExclusiveTransactionAsync(async (tx) => {
    for (const { name } of [...SYNC_TABLES].reverse()) await tx.runAsync(`DELETE FROM ${name}`);
    await tx.runAsync('DELETE FROM scheduled_notifications');
    await tx.runAsync('UPDATE sync_state SET last_pulled_at = NULL WHERE id = 1');
  });
  notifyChange('sync');
}
