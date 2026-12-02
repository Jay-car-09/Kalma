import { useRouter } from 'expo-router';
import { useEffect, useState } from 'react';
import { Alert, AppState } from 'react-native';

import { onChange } from '@/data/events';
import { setOwner } from '@/data/owner';
import i18n from '@/i18n';

import { confirmAccountExists, wipeIfSignedOutElsewhere } from './account';
import { useSession } from './session';
import {
  getSyncStatus,
  onSyncStatus,
  requestSync,
  startCloudSync,
  stopCloudSync,
  type SyncStatus,
  type UpgradeChoice,
} from './sync';
import { supabaseServer } from './syncServer';

/** Waits this long after a local change, so a burst of edits becomes one sync. */
const CHANGE_DEBOUNCE_MS = 2_000;

/**
 * Wires every sync trigger (accounts-security §4): sign-in (incl. a session restored at app start),
 * return to foreground, and ~2 s after any local change. Guests never touch the network.
 * Also notices an account deleted or signed out on another phone (§6) and wipes this one.
 * Mount once, after the database is ready.
 */
export function useCloudSync(ready: boolean) {
  const { loading, user } = useSession();
  const userId = user?.id ?? null;
  const router = useRouter();

  useEffect(() => {
    setOwner(userId); // new rows belong to the signed-in account, or to no one for a guest
    if (!ready || loading) return; // while the saved session loads, user is null even when signed in
    if (!userId) {
      // Account deleted or signed out on another phone (accounts-security §6).
      wipeIfSignedOutElsewhere().then(
        (wiped) => {
          if (!wiped) return;
          router.navigate('/');
          Alert.alert(i18n.t('account.endedElsewhere.title'), i18n.t('account.endedElsewhere.message'));
        },
        (error) => console.warn('[account] could not remove the signed-out account', (error as Error)?.name),
      );
      return;
    }
    startCloudSync(userId, askHowToCombine, supabaseServer);
    // A deleted account's login keeps working for up to an hour, and its syncs still succeed (the
    // cloud just has no rows), so ask the server directly on start and on every return to the app.
    void confirmAccountExists();
    const offData = onChange((source) => source === 'local' && requestSync(CHANGE_DEBOUNCE_MS));
    const foreground = AppState.addEventListener('change', (state) => {
      if (state !== 'active') return;
      requestSync();
      void confirmAccountExists();
    });
    // A refused sync may mean the account is gone: ask the server once per failed run.
    let checked: SyncStatus['lastError'] = null;
    const offStatus = onSyncStatus(() => {
      const problem = getSyncStatus().lastError;
      if (!problem || problem === checked || (problem.kind !== 'auth' && problem.kind !== 'unknown')) return;
      checked = problem;
      void confirmAccountExists();
    });
    return () => {
      void stopCloudSync();
      offData();
      foreground.remove();
      offStatus();
    };
  }, [ready, loading, userId, router]);
}

/** The latest sync status, for the Account tab. */
export function useSyncStatus() {
  const [status, setStatus] = useState(getSyncStatus);
  useEffect(() => {
    setStatus(getSyncStatus());
    return onSyncStatus(() => setStatus(getSyncStatus()));
  }, []);
  return status;
}

/** Asked once when both this phone and the account have trackers (accounts-security §5). */
function askHowToCombine(): Promise<UpgradeChoice> {
  const t = i18n.t.bind(i18n);
  return new Promise((resolve) => {
    const ask = () =>
      Alert.alert(
        t('sync.combine.title'),
        t('sync.combine.message'),
        [
          { text: t('sync.combine.accountOnly'), onPress: confirmAccountOnly },
          { text: t('sync.combine.combine'), isPreferred: true, onPress: () => resolve('combine') },
        ],
        { cancelable: false },
      );
    const confirmAccountOnly = () =>
      Alert.alert(
        t('sync.accountOnly.title'),
        t('sync.accountOnly.message'),
        [
          { text: t('common.back'), style: 'cancel', onPress: ask },
          { text: t('sync.accountOnly.confirm'), style: 'destructive', onPress: () => resolve('accountOnly') },
        ],
        { cancelable: false },
      );
    ask();
  });
}
