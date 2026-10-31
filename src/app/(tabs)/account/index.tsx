import { useRouter } from 'expo-router';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Alert, StyleSheet, View } from 'react-native';

import { useSession } from '@/cloud/session';
import { requestSync } from '@/cloud/sync';
import { useSyncStatus } from '@/cloud/useCloudSync';
import { AppText } from '@/components/AppText';
import { Button } from '@/components/Button';
import { Screen } from '@/components/Screen';
import { ActionRow, InfoRow, SettingsSection } from '@/components/SettingsList';
import { listPaymentsForExport, listTrackersForExport } from '@/data/export';
import { paymentsCsv, trackersCsv } from '@/export/buildCsv';
import { shareCsv } from '@/export/share';
import { formatDateTime, today } from '@/lib/dates';
import { useIsPaid } from '@/settings/tier';
import { radius, spacing } from '@/theme/tokens';
import { useTheme } from '@/theme/useTheme';

type ExportKind = 'trackers' | 'payments';

export default function AccountScreen() {
  const { t, i18n } = useTranslation();
  const router = useRouter();
  const { colors } = useTheme();
  const { loading, user } = useSession();
  const isPaid = useIsPaid();
  const [busy, setBusy] = useState<ExportKind | null>(null);
  const sync = useSyncStatus();
  const when = (iso: string | null) => (iso ? formatDateTime(iso, i18n.language) : t('account.notYet'));

  async function exportCsv(kind: ExportKind) {
    setBusy(kind);
    try {
      const content =
        kind === 'trackers'
          ? trackersCsv(await listTrackersForExport(), t, i18n.language)
          : paymentsCsv(await listPaymentsForExport(), t);
      await shareCsv(`kalma-${kind}-${today()}.csv`, content, t('export.shareTitle'));
    } catch (error) {
      console.warn('[export] failed', error);
      Alert.alert(t('export.failed'));
    } finally {
      setBusy(null);
    }
  }

  return (
    <Screen title={t('account.title')}>
      {loading ? null : user ? (
        <View style={styles.section}>
          <SettingsSection title={t('account.yourAccount')}>
            <InfoRow label={t('account.email')} value={user.email ?? ''} />
            <InfoRow label={t('account.status')} value={t('account.signedIn')} />
            <InfoRow label={t('account.plan')} value={isPaid ? t('account.paid') : t('account.free')} />
            <InfoRow label={t('account.lastSynced')} value={when(sync.lastSyncedAt)} />
          </SettingsSection>
          {sync.waiting > 0 && (
            <AppText variant="caption" tone="tertiary" style={styles.hint}>
              {t('account.notSynced')}
            </AppText>
          )}
        </View>
      ) : (
        <View style={[styles.card, { backgroundColor: colors.surface, borderColor: colors.border }]}>
          <AppText variant="heading">{t('account.backupTitle')}</AppText>
          <AppText tone="secondary">{t('account.backupBody')}</AppText>
          <Button label={t('account.signInButton')} onPress={() => router.push('/account/sign-in')} />
        </View>
      )}

      <View style={styles.section}>
        <SettingsSection title={t('export.title')}>
          <ActionRow
            label={t('export.trackers')}
            icon="share-outline"
            disabled={busy !== null}
            onPress={() => exportCsv('trackers')}
          />
          <ActionRow
            label={t('export.payments')}
            icon="share-outline"
            disabled={busy !== null}
            onPress={() => exportCsv('payments')}
          />
        </SettingsSection>
        <AppText variant="caption" tone="tertiary" style={styles.hint}>
          {t('export.hint')}
        </AppText>
      </View>

      {__DEV__ && user && (
        <SettingsSection title={t('settings.developer')}>
          <ActionRow label={t('sync.dev.syncNow')} icon="sync-outline" onPress={() => requestSync()} />
          <InfoRow label={t('sync.dev.waiting')} value={String(sync.waiting)} />
          <InfoRow label={t('sync.dev.lastPulled')} value={when(sync.lastPulledAt)} />
          <InfoRow
            label={t('sync.dev.lastError')}
            value={sync.lastError ? `${t(`sync.problem.${sync.lastError.kind}`)} (${sync.lastError.code})` : t('sync.dev.none')}
          />
          {/* Placeholders for Phase 2E. */}
          <ActionRow label={t('account.signOut')} icon="log-out-outline" disabled onPress={() => {}} />
          <ActionRow label={t('account.deleteAccount')} icon="trash-outline" disabled onPress={() => {}} />
          <ActionRow
            label={t('selfTest.title')}
            icon="shield-checkmark-outline"
            onPress={() => router.push('/account/self-test')}
          />
        </SettingsSection>
      )}
    </Screen>
  );
}

const styles = StyleSheet.create({
  card: {
    gap: spacing.lg,
    padding: spacing.xl,
    borderRadius: radius.card,
    borderWidth: StyleSheet.hairlineWidth,
  },
  section: { gap: spacing.sm },
  hint: { paddingHorizontal: spacing.xs },
});
