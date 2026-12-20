import type { AiKeyTestResponse } from '@carrel/client';
import { router } from 'expo-router';
import { useState } from 'react';
import { Alert, KeyboardAvoidingView, ScrollView, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useSettings, useSpending, useInvalidateAi } from '@/api/queries';
import { Button } from '@/components/Button';
import { Icon } from '@/components/Icon';
import { GroupLabel, ListRow } from '@/components/ListRow';
import { ProgressBar } from '@/components/ProgressBar';
import { TopBar } from '@/components/Screen';
import { Sheet } from '@/components/Sheet';
import { Text } from '@/components/Text';
import { TextField } from '@/components/TextField';
import { usd, usdLimit } from '@/lib/format';
import { AI_ON_CAPTION } from '@/narration/copy';
import { useSession } from '@/session/SessionProvider';
import { useTheme } from '@/theme/ThemeProvider';
import { useSnackbar } from '@/ui/Snackbar';

function nextMonthName() {
  const d = new Date();
  return new Date(d.getFullYear(), d.getMonth() + 1, 1).toLocaleDateString('en-US', {
    month: 'long',
    day: 'numeric',
  });
}

function TestResult({ result }: { result: AiKeyTestResponse | { ok: false; message: string } }) {
  const { colors } = useTheme();
  return (
    <View className="flex-row items-start gap-2" accessibilityLiveRegion="polite">
      <View style={{ marginTop: 1 }}>
        <Icon
          name={result.ok ? 'check' : 'alert'}
          size={18}
          color={result.ok ? colors.primary : colors.danger}
        />
      </View>
      <Text variant="caption" tone={result.ok ? 'primary' : 'danger'} className="flex-1">
        {result.ok
          ? `OpenRouter accepted the key${'label' in result && result.label ? ` (${result.label})` : ''}.`
          : result.message || 'OpenRouter didn’t accept the key.'}
      </Text>
    </View>
  );
}

/** Settings → Librarian → Providers and spending: the OpenRouter key and the monthly limit. */
export default function AiProvidersScreen() {
  const insets = useSafeAreaInsets();
  const { client } = useSession();
  const snack = useSnackbar();
  const settings = useSettings();
  const s = settings.data;
  const spending = useSpending();
  const invalidate = useInvalidateAi();
  const [keyText, setKeyText] = useState('');
  const [keyErr, setKeyErr] = useState<string | null>(null);
  const [replacing, setReplacing] = useState(false);
  const [busy, setBusy] = useState<null | 'save' | 'test' | 'remove'>(null);
  const [test, setTest] = useState<AiKeyTestResponse | { ok: false; message: string } | null>(null);
  const [limitOpen, setLimitOpen] = useState(false);
  const [limitText, setLimitText] = useState('');
  const [limitErr, setLimitErr] = useState<string | null>(null);
  const [limitBusy, setLimitBusy] = useState(false);

  const keySet = !!s?.openrouterKeySet;
  const fromEnv = !!s?.openrouterKeyFromEnv;
  const showField = !keySet || replacing;
  const sp = spending.data;

  const runTest = async () => {
    setBusy('test');
    try {
      setTest(await client.testAiKey());
    } catch (e) {
      setTest({
        ok: false,
        message: e instanceof Error ? e.message : 'Couldn’t reach OpenRouter.',
      });
    } finally {
      setBusy(null);
    }
  };

  const saveKey = async () => {
    const k = keyText.trim();
    if (!k) return setKeyErr('Paste your OpenRouter API key.');
    if (!/^sk-or-/.test(k) || k.length < 20)
      return setKeyErr('That doesn’t look like an OpenRouter key. They start with “sk-or-”.');
    setBusy('save');
    setKeyErr(null);
    try {
      await client.setAiKey(k);
      const t = await client
        .testAiKey()
        .catch((e: unknown) => ({
          ok: false as const,
          message: e instanceof Error ? e.message : 'Couldn’t reach OpenRouter.',
        }));
      setTest(t);
      setKeyText('');
      setReplacing(false);
      await invalidate();
      snack.show(
        t.ok
          ? 'Key saved. You can turn on AI features now.'
          : 'Key saved, but OpenRouter didn’t accept it.',
      );
    } catch (e) {
      setKeyErr(e instanceof Error ? e.message : 'Couldn’t save the key. Try again.');
    } finally {
      setBusy(null);
    }
  };

  const removeKey = () => {
    Alert.alert(
      'Remove the OpenRouter key?',
      'AI features turn off. Audiobooks Carrel already made stay in your library.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Remove',
          style: 'destructive',
          onPress: async () => {
            setBusy('remove');
            try {
              await client.deleteAiKey();
              setTest(null);
              await invalidate();
              snack.show('Key removed. AI features are off.');
            } catch (e) {
              snack.show(e instanceof Error ? e.message : 'Couldn’t remove the key.');
            } finally {
              setBusy(null);
            }
          },
        },
      ],
    );
  };

  const openLimit = () => {
    setLimitText(String(s?.monthlyLimitUsd ?? 10));
    setLimitErr(null);
    setLimitOpen(true);
  };

  const saveLimit = async () => {
    const n = Number(limitText.replace(/[$,\s]/g, ''));
    if (!limitText.trim() || !Number.isFinite(n) || n < 0)
      return setLimitErr('Use an amount in dollars, like 10.');
    if (n > 100_000) return setLimitErr('Keep it under $100,000.');
    setLimitBusy(true);
    try {
      await client.updateSettings({ monthlyLimitUsd: Math.round(n * 100) / 100 });
      await invalidate();
      setLimitOpen(false);
    } catch (e) {
      setLimitErr(e instanceof Error ? e.message : 'Couldn’t save. Try again.');
    } finally {
      setLimitBusy(false);
    }
  };

  return (
    <View className="flex-1 bg-bg">
      <TopBar title="Providers and spending" onBack={() => router.back()} />
      <KeyboardAvoidingView behavior="height" style={{ flex: 1 }}>
        <ScrollView
          contentContainerStyle={{ paddingBottom: insets.bottom + 32 }}
          keyboardShouldPersistTaps="handled"
        >
          <GroupLabel>OpenRouter</GroupLabel>
          <Text variant="caption" muted className="px-4 pb-2">
            Carrel reaches ElevenLabs and Microsoft voices through OpenRouter. Your key is kept
            encrypted on your server and never shown again.
          </Text>
          {keySet ? (
            <ListRow
              title="API key"
              caption={
                fromEnv
                  ? 'Set on the server (OPENROUTER_API_KEY)'
                  : (s?.openrouterKeyHint ?? 'Saved on your server')
              }
            />
          ) : null}
          {keySet ? (
            <View className="flex-row flex-wrap gap-3 px-4 pb-2">
              <Button label="Test" size="sm" loading={busy === 'test'} onPress={runTest} />
              {!fromEnv ? (
                <Button
                  label="Replace"
                  size="sm"
                  disabled={replacing}
                  onPress={() => setReplacing(true)}
                />
              ) : null}
              {!fromEnv ? (
                <Button
                  label="Remove"
                  size="sm"
                  variant="danger"
                  loading={busy === 'remove'}
                  onPress={removeKey}
                />
              ) : null}
            </View>
          ) : null}
          {showField ? (
            <View className="gap-3 px-4 pt-2">
              <TextField
                label={replacing ? 'New API key' : 'API key'}
                value={keyText}
                onChangeText={(t) => {
                  setKeyText(t);
                  setKeyErr(null);
                }}
                placeholder="sk-or-…"
                secureTextEntry
                revealable
                autoCapitalize="none"
                autoCorrect={false}
                autoComplete="off"
                importantForAutofill="no"
                returnKeyType="done"
                onSubmitEditing={saveKey}
                error={keyErr}
                hint="Make one at openrouter.ai/keys. Checking it is free."
              />
              <View className="flex-row gap-3">
                <Button
                  label="Save key"
                  variant="primary"
                  loading={busy === 'save'}
                  onPress={saveKey}
                />
                {replacing ? (
                  <Button
                    label="Cancel"
                    onPress={() => {
                      setReplacing(false);
                      setKeyText('');
                      setKeyErr(null);
                    }}
                  />
                ) : null}
              </View>
            </View>
          ) : null}
          {test ? (
            <View className="px-4 pt-3">
              <TestResult result={test} />
            </View>
          ) : null}

          <GroupLabel>Spending</GroupLabel>
          {sp ? (
            <View className="gap-2 px-4 pb-2">
              <Text variant="body-strong">{`${usd(sp.monthUsd)} of your ${usdLimit(sp.limitUsd)} monthly limit`}</Text>
              <ProgressBar value={sp.limitUsd > 0 ? sp.monthUsd / sp.limitUsd : 1} />
              <Text variant="caption" muted>
                {`${usd(sp.leftUsd)} left this month. It starts again on ${nextMonthName()}.`}
              </Text>
              {sp.running.map((r) => (
                <Text key={r.jobId} variant="caption" muted>
                  {`Making an audiobook · ${usd(r.spentUsd)} so far · up to ${usdLimit(r.ceilingUsd)}`}
                </Text>
              ))}
            </View>
          ) : keySet && spending.isLoading ? (
            <Text variant="caption" muted className="px-4">
              Loading…
            </Text>
          ) : null}
          <ListRow
            title="Monthly limit"
            value={s ? usdLimit(s.monthlyLimitUsd) : ''}
            chevron
            disabled={!s}
            onPress={openLimit}
          />
          <Text variant="caption" muted className="px-4 pt-2">
            {AI_ON_CAPTION}
          </Text>
        </ScrollView>
      </KeyboardAvoidingView>

      <Sheet
        visible={limitOpen}
        onClose={() => setLimitOpen(false)}
        title="Monthly limit"
        note="Chats and AI-made cards stop at this. Audiobooks ask you first, and can go over it only if you approve."
        closeButton={false}
        footer={
          <>
            <View className="flex-1" />
            <Button label="Cancel" onPress={() => setLimitOpen(false)} />
            <Button label="Save" variant="primary" loading={limitBusy} onPress={saveLimit} />
          </>
        }
      >
        <View className="px-6">
          <TextField
            label="Dollars a month"
            value={limitText}
            onChangeText={(t) => {
              setLimitText(t);
              setLimitErr(null);
            }}
            keyboardType="decimal-pad"
            autoFocus
            returnKeyType="done"
            onSubmitEditing={saveLimit}
            error={limitErr}
          />
        </View>
      </Sheet>
    </View>
  );
}
