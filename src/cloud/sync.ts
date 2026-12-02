import { notifyChange } from '@/data/events';
import {
  adoptGuestData,
  applyPulled,
  countWaiting,
  getLastPulledAt,
  hasGuestData,
  markPushed,
  removeGuestData,
  rowsToPush,
  setLastPulledAt,
  SYNC_TABLES,
  type SyncRow,
  type SyncTable,
} from '@/data/sync';
import { readSetting, writeSetting } from '@/lib/storage';
import { requestReminderSync } from '@/reminders/sync';

// Cloud sync for account users (accounts-security §4–5): local-first, push then pull, latest
// change wins per row. Guests never get here. Nothing here throws into the app or blocks it:
// a failed run keeps needs_push and retries later. Logs carry error kinds and codes only, never
// row contents or emails (accounts-security §7.3).

export type SyncProblem = 'offline' | 'auth' | 'server' | 'unknown';

/** A failed cloud request. `code` is a Postgres/HTTP code, never the server's message (it can quote row data). */
export class SyncError extends Error {
  constructor(
    public readonly kind: SyncProblem,
    public readonly code: string,
  ) {
    super(`Sync ${kind} ${code}`);
    this.name = 'SyncError';
  }
}

/** Where a page of rows starts: after this server time, and after this key among rows with the same time. */
export type PullCursor = { at: string; key: string };

/** The cloud, as sync needs it. The real one is src/cloud/syncServer.ts; tests use a fake. */
export type SyncServer = {
  /** Saves rows; returns the keys the server actually wrote (older updates are skipped). */
  upsert(table: string, key: string, rows: SyncRow[]): Promise<string[]>;
  /** Rows changed after `after` (all rows when null), oldest first, incl. soft-deleted, with server_updated_at. */
  pull(table: string, key: string, after: PullCursor | null, limit: number): Promise<SyncRow[]>;
  /** Today's cloud copy of specific rows. */
  fetch(table: string, key: string, keys: string[]): Promise<SyncRow[]>;
  /** Does the signed-in account have any (not deleted) trackers in the cloud? */
  hasData(): Promise<boolean>;
};

const PUSH_BATCH = 200;
const PULL_PAGE = 500;
// The server stamps rows with its transaction's start time, so a slow save can commit "in the past".
// Re-reading a little before the cursor never misses those rows; re-applying a row changes nothing.
const PULL_OVERLAP_MS = 10_000;
const ZERO_UUID = '00000000-0000-0000-0000-000000000000';

/** Server timestamps look like 2026-11-01T04:17:00.123456+00:00; JavaScript dates only take milliseconds. */
export function serverTimeMs(at: string): number {
  const m = /^(.{19})(?:\.(\d+))?(Z|[+-]\d\d:\d\d)$/.exec(at);
  return m ? Date.parse(`${m[1]}.${(m[2] ?? '').padEnd(3, '0').slice(0, 3)}${m[3]}`) : NaN;
}

/**
 * One sync run (accounts-security §4): push this account's changed rows, pull everything newer than
 * the last pull (incl. deletions), then rebuild reminders. Throws on failure; needs_push stays set.
 */
export async function syncNow(server: SyncServer, userId: string): Promise<void> {
  if (!userId) throw new Error('syncNow needs the signed-in account id'); // never push a row without an owner

  // 1. Push, parents first. Rows the server skipped as older are re-read in step 2.
  const rejected = new Map<SyncTable, string[]>();
  for (const table of SYNC_TABLES) {
    const rows = await rowsToPush(table, userId);
    for (let i = 0; i < rows.length; i += PUSH_BATCH) {
      const batch = rows.slice(i, i + PUSH_BATCH);
      const saved = new Set(await server.upsert(table.name, table.key, batch));
      // Skipped rows keep needs_push until their newer cloud copy is saved here, so a run that
      // fails before that point simply tries again.
      await markPushed(table, batch.filter((r) => saved.has(String(r[table.key]))));
      const skipped = batch.map((r) => String(r[table.key])).filter((k) => !saved.has(k));
      rejected.set(table, [...(rejected.get(table) ?? []), ...skipped]);
    }
  }

  // 2. Pull, parents first, in pages.
  const lastPulled = await getLastPulledAt();
  let newest = lastPulled;
  let changed = 0;
  for (const table of SYNC_TABLES) {
    let after: PullCursor | null = lastPulled
      ? { at: new Date(serverTimeMs(lastPulled) - PULL_OVERLAP_MS).toISOString(), key: ZERO_UUID }
      : null;
    for (;;) {
      const page = await server.pull(table.name, table.key, after, PULL_PAGE);
      if (page.length === 0) break;
      changed += await applyPulled(table, page);
      const last = page[page.length - 1];
      after = { at: String(last.server_updated_at), key: String(last[table.key]) };
      if (!newest || serverTimeMs(after.at) > serverTimeMs(newest)) newest = after.at;
      if (page.length < PULL_PAGE) break;
    }
    // A skipped row's newer version may be older than the cursor (e.g. a phone clock running behind).
    const skipped = rejected.get(table) ?? [];
    for (let i = 0; i < skipped.length; i += PUSH_BATCH) {
      changed += await applyPulled(table, await server.fetch(table.name, table.key, skipped.slice(i, i + PUSH_BATCH)));
    }
  }
  if (newest && newest !== lastPulled) await setLastPulledAt(newest);
  if (changed > 0) notifyChange('sync');

  // 3. Reminders match the merged data.
  requestReminderSync();
}

export type UpgradeChoice = 'combine' | 'accountOnly';

/**
 * Guest → account upgrade (accounts-security §5), run before the first sync after sign-in.
 * No guest data: nothing to ask. New account: the guest data becomes the account's. Both have
 * data: ask once. Limits never delete data: everything is kept, even over the Free limits.
 */
export async function prepareAccount(
  server: SyncServer,
  userId: string,
  ask: () => Promise<UpgradeChoice>,
): Promise<void> {
  if ((await hasGuestData()) && (await server.hasData()) && (await ask()) === 'accountOnly') {
    await removeGuestData();
  }
  await adoptGuestData(userId); // also picks up guest rows that were deleted, so nothing is left ownerless
}

// ── Runner: when sync happens (accounts-security §4). One run at a time. ──

export type SyncStatus = {
  /** ISO time of the last successful run on this phone. */
  lastSyncedAt: string | null;
  /** Rows changed on this phone and not yet in the cloud. */
  waiting: number;
  lastPulledAt: string | null;
  lastError: { kind: SyncProblem; code: string } | null;
};

type Session = { userId: string; server: SyncServer; ask: () => Promise<UpgradeChoice>; prepared: boolean };

let session: Session | null = null;
let timer: ReturnType<typeof setTimeout> | undefined;
let active: Promise<void> | null = null; // the run on its way, if any
let again = false;
let failures = 0;
let status: SyncStatus = { lastSyncedAt: null, waiting: 0, lastPulledAt: null, lastError: null };
const statusListeners = new Set<() => void>();

const lastSyncedKey = (userId: string) => `sync.lastSyncedAt.${userId}`;

/** Waits after a failure: 5 s, 10 s, 20 s … up to 5 minutes. */
export function retryDelayMs(failureCount: number): number {
  return Math.min(5_000 * 2 ** (failureCount - 1), 5 * 60_000);
}

function setStatus(patch: Partial<SyncStatus>) {
  status = { ...status, ...patch };
  statusListeners.forEach((listener) => listener());
}

async function refreshStatus() {
  const current = session;
  if (!current) return;
  try {
    const [waiting, pulled] = await Promise.all([countWaiting(current.userId), getLastPulledAt()]);
    const pulledMs = pulled ? serverTimeMs(pulled) : NaN;
    const lastPulledAt = Number.isNaN(pulledMs) ? null : new Date(pulledMs).toISOString();
    if (session === current) setStatus({ waiting, lastPulledAt });
  } catch (error) {
    console.warn('[sync] could not read sync status', (error as Error)?.name);
  }
}

/** Starts syncing for a signed-in account: upgrade check, then a first run right away. */
export function startCloudSync(userId: string, ask: () => Promise<UpgradeChoice>, server: SyncServer) {
  void stopCloudSync();
  session = { userId, server, ask, prepared: false };
  failures = 0;
  status = { lastSyncedAt: null, waiting: 0, lastPulledAt: null, lastError: null };
  readSetting(lastSyncedKey(userId)).then((at) => {
    if (session?.userId === userId && !status.lastSyncedAt) setStatus({ lastSyncedAt: at });
  });
  requestSync();
}

/** Stops all syncing. Resolves once a run already on its way has finished, so nothing lands after a wipe. */
export function stopCloudSync(): Promise<void> {
  clearTimeout(timer);
  session = null;
  return active ?? Promise.resolve();
}

/** Sign out (§6): one last sync, after any run on its way, then how many changes are still not in the cloud. */
export async function syncAndCountWaiting(): Promise<number> {
  const current = session;
  if (!current) return 0;
  clearTimeout(timer);
  await active;
  await run();
  return countWaiting(current.userId);
}

/** Syncs after `delayMs` (0 = now). A newer request replaces a waiting one. Never throws. */
export function requestSync(delayMs = 0) {
  if (!session) return;
  clearTimeout(timer);
  timer = setTimeout(run, delayMs);
  void refreshStatus();
}

function run(): Promise<void> {
  if (active) {
    again = true;
    return active;
  }
  active = runOnce().finally(() => {
    active = null;
    if (again) {
      again = false;
      requestSync();
    }
  });
  return active;
}

async function runOnce() {
  const current = session;
  if (!current) return;
  try {
    if (!current.prepared) {
      await prepareAccount(current.server, current.userId, current.ask);
      current.prepared = true;
    }
    await syncNow(current.server, current.userId);
    failures = 0;
    const now = new Date().toISOString();
    if (session === current) setStatus({ lastSyncedAt: now, lastError: null });
    void writeSetting(lastSyncedKey(current.userId), now);
  } catch (error) {
    const problem = error instanceof SyncError ? error : new SyncError('unknown', (error as Error)?.name ?? '');
    console.warn('[sync] failed', problem.kind, problem.code);
    failures += 1;
    if (session === current) {
      setStatus({ lastError: { kind: problem.kind, code: problem.code } });
      timer = setTimeout(run, retryDelayMs(failures));
    }
  }
  await refreshStatus();
}

export function getSyncStatus(): SyncStatus {
  return status;
}

export function onSyncStatus(listener: () => void): () => void {
  statusListeners.add(listener);
  return () => statusListeners.delete(listener);
}
