import { isAuthApiError } from '@supabase/supabase-js';

import { setOwner } from '@/data/owner';
import { clearAllData, hasAccountData } from '@/data/sync';
import { cancelAllReminders } from '@/reminders/sync';

import { getSupabase } from './supabase';
import { stopCloudSync, syncAndCountWaiting } from './sync';

// Sign out, delete account, and "signed out elsewhere" (accounts-security §6). All three end the
// same way: wipeLocalAccountData(), leaving a fresh, empty guest. Logs carry codes only (§7.3).

let wiping = false;

/**
 * Removes the account from this phone: its trackers, payments, reminders, sync cursor and login
 * session. Device preferences (theme, language, reminder time, app lock) stay.
 */
export async function wipeLocalAccountData(): Promise<void> {
  wiping = true;
  try {
    await wipe();
  } finally {
    wiping = false;
  }
}

async function wipe() {
  await stopCloudSync(); // waits for a run on its way, so nothing is pulled back after the wipe
  setOwner(null);
  // Data first: if the app stops halfway, the phone is still signed in and simply syncs again.
  await clearAllData();
  await cancelAllReminders();
  await getSupabase().auth.signOut({ scope: 'local' }); // clears the saved session, even offline
}

/**
 * Sign out: a last sync, then a warning if changes would be lost (`confirmLoss` resolves true to
 * sign out anyway), then the wipe. Returns false if the user kept the account.
 */
export async function signOut(confirmLoss: () => Promise<boolean>): Promise<boolean> {
  if ((await syncAndCountWaiting()) > 0 && !(await confirmLoss())) return false;
  await wipeLocalAccountData();
  return true;
}

export type DeleteResult = 'deleted' | 'offline' | 'failed';

/** Deletes the account in the cloud, then wipes this phone. If the server call fails, nothing is deleted here. */
export async function deleteAccount(): Promise<DeleteResult> {
  let result: { error: { code?: string } | null; status: number };
  try {
    result = await getSupabase().rpc('delete_my_account');
  } catch (error) {
    console.warn('[account] delete failed', (error as Error)?.name);
    return 'failed';
  }
  if (result.error) {
    console.warn('[account] delete failed', result.status, result.error.code);
    return result.status === 0 ? 'offline' : 'failed'; // 0: the request never got an answer
  }
  await wipeLocalAccountData();
  return 'deleted';
}

/**
 * Runs whenever the phone is a guest. A guest phone holding an account's rows means the session
 * ended without a sign-out here: the account was deleted, or signed out on another phone, and
 * Supabase dropped the session when the server refused it. Returns true if it wiped.
 */
export async function wipeIfSignedOutElsewhere(): Promise<boolean> {
  try {
    getSupabase();
  } catch {
    return false; // cloud not set up (dev): never wipe
  }
  if (wiping) return false; // a sign-out or delete is already wiping, or this check runs twice
  wiping = true;
  try {
    if (!(await hasAccountData())) return false;
    await wipe();
    return true;
  } finally {
    wiping = false;
  }
}

/**
 * After a failed sync: asks the server whether this account still exists. If the server refuses
 * the session, it ends here, and wipeIfSignedOutElsewhere() takes over. Offline: nothing happens.
 */
export async function confirmAccountExists(): Promise<void> {
  const auth = getSupabase().auth;
  try {
    const { error } = await auth.getUser();
    if (isAuthApiError(error) && [401, 403, 404].includes(error.status)) {
      console.warn('[account] session refused', error.status, error.code);
      await auth.signOut({ scope: 'local' });
    }
  } catch (error) {
    console.warn('[account] could not check the account', (error as Error)?.name);
  }
}
