import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';

import type { SyncRow } from '@/data/sync';
import type { TrackerInput } from '@/data/trackers';

import type { PullCursor, SyncServer, UpgradeChoice } from '../sync';

jest.mock('@/data/db'); // src/data/__mocks__/db.ts — real SQL on Node's SQLite, one database per phone
jest.mock('expo-crypto', () => ({ randomUUID: () => require('node:crypto').randomUUID() }));
jest.mock('@/reminders/sync', () => ({ requestReminderSync: jest.fn() }));
jest.mock('@/lib/storage', () => ({ readSetting: async () => null, writeSetting: async () => {} }));

const { db } = require('@/data/db');
const { migrate } = require('@/data/migrations');
const { setOwner } = require('@/data/owner') as typeof import('@/data/owner');
const trackers = require('@/data/trackers') as typeof import('@/data/trackers');
const payments = require('@/data/payments') as typeof import('@/data/payments');
const local = require('@/data/sync') as typeof import('@/data/sync');
const { listReminderTrackers } = require('@/data/reminders') as typeof import('@/data/reminders');
const { LimitError } = require('@/data/limits') as typeof import('@/data/limits');
const { planReminders } = require('@/reminders/plan') as typeof import('@/reminders/plan');
const { requestReminderSync } = require('@/reminders/sync');
const sync = require('../sync') as typeof import('../sync');

const ME = '11111111-1111-4111-8111-111111111111';

/**
 * Behaves like the Supabase tables (supabase/migrations/0001): RLS to one account, user_id
 * required, a payment's tracker must exist, older updates skipped, server_updated_at from its own clock.
 */
class FakeCloud implements SyncServer {
  tables = new Map<string, Map<string, SyncRow>>(local.SYNC_TABLES.map((t) => [t.name, new Map()]));
  online = true;
  pushOrder: string[] = [];
  private clock = 0;

  constructor(private readonly userId: string) {}

  private check() {
    if (!this.online) throw new sync.SyncError('offline', '0');
  }

  private now() {
    this.clock += 1;
    return new Date(Date.UTC(2026, 10, 1) + this.clock).toISOString().replace('Z', '000+00:00'); // microsecond format
  }

  rows(table: string) {
    return [...this.tables.get(table)!.values()];
  }

  async upsert(table: string, key: string, rows: SyncRow[]) {
    this.check();
    this.pushOrder.push(table);
    const saved: string[] = [];
    for (const row of rows) {
      if (!row.user_id) throw new sync.SyncError('unknown', '23502'); // user_id is NOT NULL
      if (row.user_id !== this.userId) throw new sync.SyncError('auth', '42501'); // RLS
      if (table !== 'trackers' && !this.tables.get('trackers')!.has(String(row.tracker_id))) {
        throw new sync.SyncError('unknown', '23503'); // foreign key
      }
      const existing = this.tables.get(table)!.get(String(row[key]));
      if (existing && String(row.updated_at) < String(existing.updated_at)) continue; // reject_older_update
      this.tables.get(table)!.set(String(row[key]), { ...row, server_updated_at: this.now() });
      saved.push(String(row[key]));
    }
    return saved;
  }

  async pull(table: string, key: string, after: PullCursor | null, limit: number) {
    this.check();
    const time = (r: SyncRow) => sync.serverTimeMs(String(r.server_updated_at));
    return this.rows(table)
      .filter((r) => {
        if (!after) return true;
        const at = sync.serverTimeMs(after.at);
        return time(r) > at || (time(r) === at && String(r[key]) > after.key);
      })
      .sort((a, b) => time(a) - time(b) || String(a[key]).localeCompare(String(b[key])))
      .slice(0, limit);
  }

  async fetch(table: string, key: string, keys: string[]) {
    this.check();
    return this.rows(table).filter((r) => keys.includes(String(r[key])));
  }

  async hasData() {
    this.check();
    return this.rows('trackers').some((r) => r.deleted_at == null);
  }
}

const input = (overrides: Partial<TrackerInput> = {}): TrackerInput => ({
  direction: 'owe',
  name: 'BPI Card',
  amountCentavos: 245050,
  debtType: 'credit_card',
  dueDate: '2026-11-15',
  recurrence: { type: 'monthly', day: 15 },
  urgency: 'normal',
  notify: false,
  startingBalanceCentavos: null,
  interestRate: null,
  interestPeriod: null,
  statementCutoffDay: null,
  notes: null,
  ...overrides,
});

/** Switches to a phone; its new rows belong to `userId` (null = guest). */
async function phone(name: string, userId: string | null = ME) {
  db.use(name);
  await migrate(db);
  setOwner(userId);
}

const active = () => trackers.listTrackers({ direction: 'all', status: 'active' });
const names = async () => (await active()).map((t) => t.name).sort();
const never = async (): Promise<UpgradeChoice> => {
  throw new Error('should not ask');
};

let cloud: FakeCloud;

beforeEach(() => {
  db.reset();
  cloud = new FakeCloud(ME);
  jest.clearAllMocks();
});

afterEach(() => {
  jest.useRealTimers();
});

describe('syncNow', () => {
  it('push then pull: a tracker and its payment made on one phone arrive on the other', async () => {
    await phone('A');
    const id = await trackers.createTracker(input(), false);
    const paymentId = await payments.markPaid(id, { amountCentavos: 245050, paidOn: '2026-11-14', note: null });
    await sync.syncNow(cloud, ME);

    expect(await local.countWaiting(ME)).toBe(0);
    for (const table of ['trackers', 'debt_details', 'payments']) {
      expect(cloud.rows(table).map((r) => r.user_id)).toEqual([ME]);
    }
    expect(requestReminderSync).toHaveBeenCalled();

    await phone('B');
    await sync.syncNow(cloud, ME);
    expect(await names()).toEqual(['BPI Card']);
    expect((await payments.listPayments(id)).map((p) => p.id)).toEqual([paymentId]);
    expect((await active())[0].dueDate).toBe('2026-12-15');
    expect(await local.countWaiting(ME)).toBe(0); // pulled rows are not pushed back
  });

  it('latest change wins when two phones edit the same tracker, even if the older edit arrives last', async () => {
    jest.useFakeTimers({ now: new Date('2026-11-01T01:00:00.000Z'), doNotFake: ['nextTick', 'queueMicrotask'] });
    await phone('A');
    const id = await trackers.createTracker(input(), false);
    await sync.syncNow(cloud, ME);
    await phone('B');
    await sync.syncNow(cloud, ME);

    jest.setSystemTime(new Date('2026-11-01T02:00:00.000Z'));
    await phone('A');
    await trackers.updateTracker(id, input({ name: 'Older edit' }), false);
    jest.setSystemTime(new Date('2026-11-01T03:00:00.000Z'));
    await phone('B');
    await trackers.updateTracker(id, input({ name: 'Newer edit' }), false);

    await sync.syncNow(cloud, ME); // B (newer) reaches the cloud first
    await phone('A');
    await sync.syncNow(cloud, ME); // A's older edit is rejected, and A takes the newer one
    expect(await names()).toEqual(['Newer edit']);
    expect(await local.countWaiting(ME)).toBe(0);
    await phone('B');
    await sync.syncNow(cloud, ME);
    expect(await names()).toEqual(['Newer edit']);
    expect(cloud.rows('trackers')[0].name).toBe('Newer edit');
  });

  it('an unpushed newer edit on this phone survives a pull of an older cloud version', async () => {
    jest.useFakeTimers({ now: new Date('2026-11-01T01:00:00.000Z'), doNotFake: ['nextTick', 'queueMicrotask'] });
    await phone('A');
    const id = await trackers.createTracker(input(), false);
    await sync.syncNow(cloud, ME);
    jest.setSystemTime(new Date('2026-11-01T02:00:00.000Z'));
    await trackers.updateTracker(id, input({ name: 'Edited offline' }), false);

    await local.applyPulled(local.SYNC_TABLES[0], cloud.rows('trackers')); // the older copy comes back
    expect(await names()).toEqual(['Edited offline']);
    expect(await local.countWaiting(ME)).toBe(2); // tracker + details still waiting
  });

  it('a delete on one phone reaches the other, with its payment history', async () => {
    await phone('A');
    const id = await trackers.createTracker(input(), false);
    await payments.markPaid(id, { amountCentavos: 245050, paidOn: '2026-11-14', note: null });
    await sync.syncNow(cloud, ME);
    await phone('B');
    await sync.syncNow(cloud, ME);
    expect(await names()).toEqual(['BPI Card']);

    await phone('A');
    await trackers.deleteTracker(id);
    await sync.syncNow(cloud, ME);
    await phone('B');
    await sync.syncNow(cloud, ME);
    expect(await names()).toEqual([]);
    expect(await payments.listPayments(id)).toEqual([]);
    expect(cloud.rows('payments').every((r) => r.deleted_at != null)).toBe(true);
  });

  it('pushes trackers before their details and payments', async () => {
    await phone('A');
    const id = await trackers.createTracker(input(), false);
    await payments.markPaid(id, { amountCentavos: 245050, paidOn: '2026-11-14', note: null });
    await sync.syncNow(cloud, ME);
    expect(cloud.pushOrder).toEqual(['trackers', 'debt_details', 'payments']);
  });

  it('offline: the run fails, nothing is lost, and the next run catches up', async () => {
    await phone('A');
    await trackers.createTracker(input(), false);
    cloud.online = false;
    await expect(sync.syncNow(cloud, ME)).rejects.toMatchObject({ kind: 'offline' });
    expect(await local.countWaiting(ME)).toBe(2);
    expect(await names()).toEqual(['BPI Card']);

    cloud.online = true;
    await sync.syncNow(cloud, ME);
    expect(await local.countWaiting(ME)).toBe(0);
    expect(cloud.rows('trackers')).toHaveLength(1);
  });

  it('never pushes a row without the signed-in account id', async () => {
    await phone('A', null);
    await trackers.createTracker(input({ name: 'Guest row' }), false);
    await expect(sync.syncNow(cloud, '')).rejects.toThrow();
    await sync.syncNow(cloud, ME); // guest rows wait for the upgrade; they are never pushed as they are
    expect(cloud.rows('trackers')).toEqual([]);
  });

  it('retries with longer waits, up to 5 minutes', () => {
    expect([1, 2, 3, 10].map(sync.retryDelayMs)).toEqual([5_000, 10_000, 20_000, 300_000]);
  });
});

describe('guest → account upgrade (prepareAccount)', () => {
  /** Puts trackers in the account from another phone. */
  async function accountHas(...trackerNames: string[]) {
    await phone('other');
    for (const name of trackerNames) await trackers.createTracker(input({ name }), true);
    await sync.syncNow(cloud, ME);
  }

  it('new account: guest data becomes the account’s without asking, then syncs', async () => {
    await phone('A', null);
    const id = await trackers.createTracker(input({ name: 'Guest card' }), false);
    await payments.markPaid(id, { amountCentavos: 245050, paidOn: '2026-11-14', note: null });
    setOwner(ME); // signed in

    await sync.prepareAccount(cloud, ME, never);
    expect(await local.hasGuestData()).toBe(false);
    await sync.syncNow(cloud, ME);
    expect(cloud.rows('trackers').map((r) => r.name)).toEqual(['Guest card']);
    expect(cloud.rows('payments')).toHaveLength(1);
  });

  it('both have data, Combine: this phone keeps its trackers and gets the account’s', async () => {
    await accountHas('Account card');
    await phone('A', null);
    await trackers.createTracker(input({ name: 'Guest card' }), false);
    setOwner(ME);

    const ask = jest.fn(async (): Promise<UpgradeChoice> => 'combine');
    await sync.prepareAccount(cloud, ME, ask);
    await sync.syncNow(cloud, ME);
    expect(ask).toHaveBeenCalledTimes(1);
    expect(await names()).toEqual(['Account card', 'Guest card']);
    expect(cloud.rows('trackers').map((r) => r.name).sort()).toEqual(['Account card', 'Guest card']);
  });

  it('both have data, Use account data only: this phone’s guest data is removed', async () => {
    await accountHas('Account card');
    await phone('A', null);
    const id = await trackers.createTracker(input({ name: 'Guest card' }), false);
    await payments.markPaid(id, { amountCentavos: 245050, paidOn: '2026-11-14', note: null });
    setOwner(ME);

    await sync.prepareAccount(cloud, ME, async () => 'accountOnly');
    await sync.syncNow(cloud, ME);
    expect(await names()).toEqual(['Account card']);
    expect(await db.getAllAsync('SELECT id FROM payments')).toEqual([]);
    expect(cloud.rows('trackers').map((r) => r.name)).toEqual(['Account card']);
  });

  it('no guest data on this phone: just pulls the account, without asking', async () => {
    await accountHas('Account card');
    await phone('A');
    await sync.prepareAccount(cloud, ME, never);
    await sync.syncNow(cloud, ME);
    expect(await names()).toEqual(['Account card']);
  });

  it('combining above the Free limits keeps everything; adding is blocked; only the earliest 5 notify', async () => {
    await phone('other');
    for (let i = 1; i <= 8; i++) {
      await trackers.createTracker(input({ name: `Account ${i}`, dueDate: `2026-11-${10 + i}`, notify: i <= 4 }), true);
    }
    await sync.syncNow(cloud, ME);
    await phone('A', null);
    for (let i = 1; i <= 5; i++) {
      await trackers.createTracker(input({ name: `Guest ${i}`, dueDate: `2026-11-0${i}`, notify: i <= 3 }), false);
    }
    setOwner(ME);

    await sync.prepareAccount(cloud, ME, async () => 'combine');
    await sync.syncNow(cloud, ME);

    expect(await active()).toHaveLength(13);
    expect(await trackers.getUsage()).toEqual({ trackers: 13, notified: 7 });
    await expect(trackers.createTracker(input(), false)).rejects.toBeInstanceOf(LimitError);

    const plan = planReminders(await listReminderTrackers(), new Date('2026-10-20T00:00:00'), { reminderTime: '09:00' }, false);
    const notified = new Set(plan.map((r) => r.trackerId));
    const byName = new Map((await active()).map((t) => [t.id, t.name]));
    expect([...notified].map((id) => byName.get(id)).sort()).toEqual(['Account 1', 'Account 2', 'Guest 1', 'Guest 2', 'Guest 3']);
  });
});
