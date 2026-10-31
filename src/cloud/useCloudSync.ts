import { useEffect, useState } from 'react';
import { Alert, AppState } from 'react-native';

import { onChange } from '@/data/events';
import { setOwner } from '@/data/owner';
import i18n from '@/i18n';

import { useSession } from './session';
import { getSyncStatus, onSyncStatus, requestSync, startCloudSync, stopCloudSync, type UpgradeChoice } from './sync';
import { supabaseServer } from './syncServer';

/** Waits this long after a local change, so a burst of edits becomes one sync. */
const CHANGE_DEBOUNCE_MS = 2_000;

/**
 * Wires every sync trigger (accounts-security §4): sign-in (incl. a session restored at app start),
 * return to foreground, and ~2 s after any local change. Guests never touch the network.
 * Mount once, after the database is ready.
 */
export function useCloudSync(ready: boolean) {
  const { user } = useSession();
  const userId = user?.id ?? null;

  useEffect(() => {
    setOwner(userId); // new rows belong to the signed-in account, or to no one for a guest
    if (!ready || !userId) return;
    startCloudSync(userId, askHowToCombine, supabaseServer);
    const offData = onChange((source) => source === 'local' && requestSync(CHANGE_DEBOUNCE_MS));
    const foreground = AppState.addEventListener('change', (state) => state === 'active' && requestSync());
    return () => {
      stopCloudSync();
      offData();
      foreground.remove();
    };
  }, [ready, userId]);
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
