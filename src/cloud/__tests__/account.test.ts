import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { AuthApiError } from '@supabase/supabase-js';

import type { TrackerInput } from '@/data/trackers';

import type { SyncServer } from '../sync';

jest.mock('@/data/db'); // src/data/__mocks__/db.ts — real SQL on Node's SQLite
jest.mock('expo-crypto', () => ({ randomUUID: () => require('node:crypto').randomUUID() }));
jest.mock('@/reminders/sync', () => ({ requestReminderSync: jest.fn(), cancelAllReminders: jest.fn(async () => {}) }));
// Device preferences live here (AsyncStorage on the phone).
const mockPrefs = new Map<string, string>();
jest.mock('@/lib/storage', () => ({
  readSetting: async (key: string) => mockPrefs.get(key) ?? null,
  writeSetting: async (key: string, value: string) => void mockPrefs.set(key, value),
}));
const mockAuth = {
  signOut: jest.fn(async (_options: unknown) => ({ error: null })),
  getUser: jest.fn(async (): Promise<{ error: unknown }> => ({ error: null })),
};
const mockRpc = jest.fn(async (_name: string): Promise<{ error: { code: string } | null; status: number }> => ({
  error: null,
  status: 204,
}));
jest.mock('../supabase', () => ({ getSupabase: () => ({ auth: mockAuth, rpc: mockRpc }) }));

const { db } = require('@/data/db');
const { migrate } = require('@/data/migrations');
const { setOwner } = require('@/data/owner') as typeof import('@/data/owner');
const trackers = require('@/data/trackers') as typeof import('@/data/trackers');
const payments = require('@/data/payments') as typeof import('@/data/payments');
const local = require('@/data/sync') as typeof import('@/data/sync');
const { cancelAllReminders } = require('@/reminders/sync');
const sync = require('../sync') as typeof import('../sync');
const account = require('../account') as typeof import('../account');

const ME = '11111111-1111-4111-8111-111111111111';

const input: TrackerInput = {
  direction: 'owe',
  name: 'BPI Card',
  amountCentavos: 245050,
  debtType: 'credit_card',
  dueDate: '2026-11-15',
  recurrence: { type: 'monthly', day: 15 },
  urgency: 'normal',
  notify: true,
  startingBalanceCentavos: null,
  interestRate: null,
  interestPeriod: null,
  statementCutoffDay: null,
  notes: null,
};

/** A cloud that saves everything and has nothing new to send back. */
const onlineCloud: SyncServer = {
  upsert: async (_table, key, rows) => rows.map((r) => String(r[key])),
  pull: async () => [],
  fetch: async () => [],
  hasData: async () => false,
};
const offline = async (): Promise<never> => {
  throw new sync.SyncError('offline', '0');
};
const offlineCloud: SyncServer = { upsert: offline, pull: offline, fetch: offline, hasData: offline };
const never = async (): Promise<never> => {
  throw new Error('should not ask');
};

/** A signed-in phone with one tracker, one payment, a pull cursor and one scheduled reminder. */
async function signedInPhone(owner: string | null = ME) {
  await migrate(db);
  setOwner(owner);
  const id = await trackers.createTracker(input, false);
  await payments.markPaid(id, { amountCentavos: 245050, paidOn: '2026-11-14', note: null });
  await local.setLastPulledAt('2026-11-01T04:17:00.123456+00:00');
  await db.runAsync(
    "INSERT INTO scheduled_notifications (os_notification_id, tracker_id, fire_at, kind) VALUES ('n1', ?, '2026-12-12T01:00:00.000Z', 'before_due')",
    [id],
  );
}

const count = async (table: string) => (await db.getFirstAsync(`SELECT COUNT(*) AS n FROM ${table}`)).n as number;

async function expectWiped() {
  for (const { name } of local.SYNC_TABLES) expect(await count(name)).toBe(0);
  expect(await count('scheduled_notifications')).toBe(0);
  expect(await local.getLastPulledAt()).toBeNull();
  expect(cancelAllReminders).toHaveBeenCalled();
  expect(mockAuth.signOut).toHaveBeenCalledWith({ scope: 'local' });
}

async function expectKept() {
  for (const { name } of local.SYNC_TABLES) expect(await count(name)).toBe(1);
  expect(mockAuth.signOut).not.toHaveBeenCalled();
}

beforeEach(() => {
  db.reset();
  mockPrefs.clear();
  jest.clearAllMocks();
});

afterEach(async () => {
  await sync.stopCloudSync();
});

describe('wipeLocalAccountData', () => {
  it('clears every synced table, reminders, the pull cursor and the session, and keeps device preferences', async () => {
    await signedInPhone();
    mockPrefs.set('theme', 'dark');
    mockPrefs.set('language', 'tl');
    mockPrefs.set('reminderTime', '08:30');
    mockPrefs.set('appLock', 'on');

    await account.wipeLocalAccountData();

    await expectWiped();
    expect(Object.fromEntries(mockPrefs)).toEqual({ theme: 'dark', language: 'tl', reminderTime: '08:30', appLock: 'on' });
    expect(await local.hasAccountData()).toBe(false);
  });
});

describe('signOut', () => {
  it('warns when changes are still waiting, and keeps everything on Cancel', async () => {
    await signedInPhone();
    sync.startCloudSync(ME, never, offlineCloud);
    const confirmLoss = jest.fn(async () => false);

    expect(await account.signOut(confirmLoss)).toBe(false);

    expect(confirmLoss).toHaveBeenCalledTimes(1);
    await expectKept();
  });

  it('signs out anyway when the user confirms the warning', async () => {
    await signedInPhone();
    sync.startCloudSync(ME, never, offlineCloud);

    expect(await account.signOut(async () => true)).toBe(true);
    await expectWiped();
  });

  it('wipes straight away when the last sync backed everything up', async () => {
    await signedInPhone();
    sync.startCloudSync(ME, never, onlineCloud);
    const confirmLoss = jest.fn(async () => false);

    expect(await account.signOut(confirmLoss)).toBe(true);

    expect(confirmLoss).not.toHaveBeenCalled();
    await expectWiped();
  });
});

describe('deleteAccount', () => {
  it('keeps all local data when the server call fails', async () => {
    await signedInPhone();
    mockRpc.mockResolvedValueOnce({ error: { code: '500' }, status: 500 });

    expect(await account.deleteAccount()).toBe('failed');
    await expectKept();
  });

  it('says offline and deletes nothing when there is no internet', async () => {
    await signedInPhone();
    mockRpc.mockResolvedValueOnce({ error: { code: '' }, status: 0 });

    expect(await account.deleteAccount()).toBe('offline');
    await expectKept();
  });

  it('deletes the cloud account, then wipes this phone', async () => {
    await signedInPhone();

    expect(await account.deleteAccount()).toBe('deleted');
    expect(mockRpc).toHaveBeenCalledWith('delete_my_account');
    await expectWiped();
  });
});

describe('account no longer exists', () => {
  it("a guest phone still holding the account's rows is wiped back to a fresh guest", async () => {
    await signedInPhone(); // then Supabase dropped the refused session: the app is a guest now
    setOwner(null);

    expect(await account.wipeIfSignedOutElsewhere()).toBe(true);
    await expectWiped();
  });

  it("leaves a normal guest's own data alone", async () => {
    await signedInPhone(null);

    expect(await account.wipeIfSignedOutElsewhere()).toBe(false);
    await expectKept();
  });

  it('a failed sync whose session the server refuses ends the session', async () => {
    mockAuth.getUser.mockResolvedValueOnce({ error: new AuthApiError('User not found', 403, 'user_not_found') });
    await account.confirmAccountExists();
    expect(mockAuth.signOut).toHaveBeenCalledWith({ scope: 'local' });
  });

  it('being offline never ends the session', async () => {
    mockAuth.getUser.mockResolvedValueOnce({ error: new Error('Network request failed') });
    await account.confirmAccountExists();
    expect(mockAuth.signOut).not.toHaveBeenCalled();
  });
});
