import { useRouter } from 'expo-router';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { StyleSheet, View } from 'react-native';

import { deleteAccount } from '@/cloud/account';
import { AppText } from '@/components/AppText';
import { Button } from '@/components/Button';
import { Screen } from '@/components/Screen';
import { TextField } from '@/components/TextField';
import { showToast } from '@/components/Toast';
import { spacing } from '@/theme/tokens';

/** "DELETE" in any case, ignoring spaces around it. */
const isDeleteConfirmed = (typed: string) => typed.trim().toLowerCase() === 'delete';

// Account → Delete account (accounts-security §6). Required by both app stores; works in-app.
export default function DeleteAccountScreen() {
  const { t } = useTranslation();
  const router = useRouter();
  const [typed, setTyped] = useState('');
  const [deleting, setDeleting] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  async function onDelete() {
    setProblem(null);
    setDeleting(true);
    let result;
    try {
      result = await deleteAccount();
    } catch (error) {
      // Only the wipe after a successful delete can throw. The account is gone, so the next start
      // finds a refused session and wipes again (wipeIfSignedOutElsewhere).
      console.warn('[account] wipe after delete failed', (error as Error)?.name);
      result = 'wipeFailed' as const;
    } finally {
      setDeleting(false);
    }
    if (result !== 'deleted') {
      setProblem(t(`deleteAccount.${result}`));
      return;
    }
    router.dismissAll();
    router.navigate('/');
    showToast({ message: t('deleteAccount.done') });
  }

  return (
    <Screen title={t('deleteAccount.title')} onBack={router.back}>
      <View style={styles.body}>
        <AppText>{t('deleteAccount.intro')}</AppText>
        <AppText tone="secondary">• {t('deleteAccount.allData')}</AppText>
        <AppText tone="secondary">• {t('deleteAccount.otherPhones')}</AppText>
        <AppText tone="secondary">• {t('deleteAccount.final')}</AppText>
        <AppText variant="caption" tone="tertiary">
          {t('deleteAccount.paidNote')}
        </AppText>
      </View>
      <View style={styles.form}>
        <TextField
          label={t('deleteAccount.confirmLabel')}
          value={typed}
          onChangeText={setTyped}
          error={problem}
          autoCapitalize="characters"
          autoCorrect={false}
          autoComplete="off"
        />
        <Button
          label={t('deleteAccount.button')}
          onPress={onDelete}
          disabled={!isDeleteConfirmed(typed) || deleting}
        />
      </View>
    </Screen>
  );
}

const styles = StyleSheet.create({
  body: { gap: spacing.md },
  form: { gap: spacing.xl },
});
