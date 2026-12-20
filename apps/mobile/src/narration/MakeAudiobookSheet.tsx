import {
  ApiError,
  type BookDetail,
  type Job,
  type NarrationEstimate,
  type Voice,
  type VoiceGroup,
} from '@carrel/client';
import { useEffect, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, View, useWindowDimensions } from 'react-native';

import { playPreview, stopPreview } from '@/audio/preview';
import { useSettings, useVoices } from '@/api/queries';
import { Button } from '@/components/Button';
import { Icon } from '@/components/Icon';
import { Sheet } from '@/components/Sheet';
import { Text } from '@/components/Text';
import { aboutDuration, characters, usd, usdLimit } from '@/lib/format';
import { useSession } from '@/session/SessionProvider';
import { useTheme } from '@/theme/ThemeProvider';

import { Callout, CostHero } from './parts';

const providerName = (g: VoiceGroup) => g.label.split(' · ')[0] ?? g.provider;

function message(e: unknown, fallback: string) {
  if (e instanceof ApiError) {
    if (e.code === 'monthly_limit')
      return 'That would pass your monthly limit. Raise it in Settings → Providers and spending.';
    if (e.code === 'narration_running')
      return 'Carrel is already making an audiobook. It makes one at a time.';
    if (e.code === 'network_error')
      return 'Couldn’t reach your server. Check the connection and try again.';
    return e.message || fallback;
  }
  return e instanceof Error ? e.message : fallback;
}

function VoiceRow({
  voice,
  selected,
  previewing,
  loading,
  onSelect,
  onPreview,
}: {
  voice: Voice;
  selected: boolean;
  previewing: boolean;
  loading: boolean;
  onSelect: () => void;
  onPreview: () => void;
}) {
  const { colors } = useTheme();
  return (
    <View className="min-h-14 flex-row items-center">
      <Pressable
        accessibilityRole="radio"
        accessibilityState={{ checked: selected }}
        accessibilityLabel={`${voice.name}, ${voice.accent}`}
        onPress={onSelect}
        android_ripple={{ color: colors['surface-2'] }}
        className="min-h-14 flex-1 flex-row items-center gap-4 py-2 pl-6"
      >
        <View
          className="h-5 w-5 items-center justify-center rounded-full"
          style={{ borderWidth: 2, borderColor: selected ? colors.primary : colors.outline }}
        >
          {selected ? <View className="h-2.5 w-2.5 rounded-full bg-primary" /> : null}
        </View>
        <View className="flex-1">
          <Text variant="body-strong">{voice.name}</Text>
          <Text variant="caption" muted>
            {voice.accent}
          </Text>
        </View>
      </Pressable>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={previewing ? `Stop the ${voice.name} preview` : `Preview ${voice.name}`}
        onPress={onPreview}
        className="mr-4 h-12 min-w-24 flex-row items-center justify-center gap-1.5 px-3"
      >
        {loading ? (
          <ActivityIndicator size="small" color={colors.primary} />
        ) : (
          <Icon name={previewing ? 'stop' : 'play'} size={16} color={colors.primary} />
        )}
        <Text variant="caption" tone="primary" style={{ fontWeight: '600' }}>
          {previewing ? 'Stop' : 'Preview'}
        </Text>
      </Pressable>
    </View>
  );
}

/**
 * Book ⋯ → Make a new audiobook: pick a voice (grouped by provider, with how closely read-along
 * follows it) with a one-sentence Preview, then the approval sheet ("About $5.80 · Approve up to $7").
 * Nothing is spent until the user approves (previews cost a fraction of a cent).
 */
export function MakeAudiobookSheet({
  book,
  visible,
  onClose,
  onStarted,
}: {
  book: BookDetail;
  visible: boolean;
  onClose: () => void;
  onStarted: (job: Job, ceilingUsd: number) => void;
}) {
  const { client } = useSession();
  const { colors } = useTheme();
  const { height } = useWindowDimensions();
  const settings = useSettings();
  const voices = useVoices(visible);
  const ebook = book.editions.find((e) => e.kind === 'ebook' && e.format === 'epub');
  const hasAudiobook = book.editions.some((e) => e.kind === 'audiobook');

  const [step, setStep] = useState<'voice' | 'approve'>('voice');
  const [voiceId, setVoiceId] = useState<string | null>(null);
  const [preview, setPreview] = useState<{ id: string; loading: boolean } | null>(null);
  const [estimate, setEstimate] = useState<NarrationEstimate | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (visible) {
      setStep('voice');
      setEstimate(null);
      setError(null);
      setBusy(false);
    } else {
      stopPreview();
      setPreview(null);
    }
  }, [visible]);
  useEffect(() => () => stopPreview(), []);

  const groups = voices.data?.groups ?? [];
  const group = groups.find((g) => g.voices.some((v) => v.id === voiceId));
  const voice = group?.voices.find((v) => v.id === voiceId);

  const togglePreview = async (v: Voice) => {
    setError(null);
    if (preview?.id === v.id) {
      stopPreview();
      setPreview(null);
      return;
    }
    setPreview({ id: v.id, loading: true });
    try {
      await playPreview(
        v.id,
        () => client.previewVoice({ model: v.model, voice: v.voice }),
        () => setPreview((p) => (p?.id === v.id ? null : p)),
      );
      setPreview((p) => (p?.id === v.id ? { id: v.id, loading: false } : p));
    } catch (e) {
      setPreview(null);
      setError(message(e, 'Couldn’t play the preview.'));
    }
  };

  const continueToApproval = async () => {
    if (!voice || !ebook) return;
    stopPreview();
    setPreview(null);
    setBusy(true);
    setError(null);
    try {
      const est = await client.estimateNarration(book.id, {
        ebookEditionId: ebook.id,
        model: voice.model,
        voice: voice.voice,
      });
      setEstimate(est);
      setStep('approve');
    } catch (e) {
      setError(message(e, 'Couldn’t work out the cost. Try again.'));
    } finally {
      setBusy(false);
    }
  };

  const approve = async () => {
    if (!estimate) return;
    setBusy(true);
    setError(null);
    try {
      const job = await client.startNarration(estimate.estimateId);
      onStarted(job, estimate.ceilingUsd);
    } catch (e) {
      setError(message(e, 'Couldn’t start making the audiobook.'));
    } finally {
      setBusy(false);
    }
  };

  if (step === 'approve' && estimate && voice && group) {
    const limit = settings.data?.monthlyLimitUsd;
    const ceiling = usdLimit(estimate.ceilingUsd);
    const provider = providerName(group);
    return (
      <Sheet
        visible={visible}
        onClose={onClose}
        title="Make a new audiobook?"
        note={`${book.title}, all ${estimate.chapters} ${estimate.chapters === 1 ? 'chapter' : 'chapters'}.${hasAudiobook ? ' Your current audiobook stays.' : ''}`}
        closeButton={false}
        footer={
          <>
            <View style={{ flex: 1 }}>
              <Button label="Cancel" block onPress={onClose} />
            </View>
            <View style={{ flex: 1.4 }}>
              <Button
                label={`Approve up to ${ceiling}`}
                variant="primary"
                block
                loading={busy}
                onPress={approve}
              />
            </View>
          </>
        }
      >
        <ScrollView style={{ maxHeight: height * 0.55 }}>
          <View className="gap-4 px-6 pt-2">
            <CostHero
              overline="ESTIMATED COST"
              amount={`About ${usd(estimate.costUsd)}`}
              caption={`${provider} · “${voice.name}” voice · ${characters(estimate.characters)} · ${aboutDuration(estimate.minutes)} to make`}
            />
            {estimate.overLimit ? (
              <Callout kind="warn">
                {`That’s over your ${limit !== undefined ? `${usdLimit(limit)} ` : ''}monthly limit (${usd(estimate.monthLeftUsd)} left). Approving lets this one job spend up to ${ceiling}. If it would cost more, Carrel stops and asks again.`}
              </Callout>
            ) : (
              <Text variant="caption" muted>
                {`${usd(estimate.monthLeftUsd)} left this month${limit !== undefined ? ` of your ${usdLimit(limit)} limit` : ''}. If it would cost more than ${ceiling}, Carrel stops and asks again.`}
              </Text>
            )}
            {group.priceIsEstimate ? (
              <Callout kind="info">
                OpenRouter’s price list couldn’t be read, so this uses Carrel’s own price table.
              </Callout>
            ) : null}
            <Callout kind="info">
              {`Only the book’s text goes to ${provider}. Carrel builds the audiobook on your server, in the background, and tells you when it’s ready.`}
            </Callout>
            {error ? (
              <Text variant="caption" tone="danger" accessibilityLiveRegion="polite">
                {error}
              </Text>
            ) : null}
          </View>
        </ScrollView>
      </Sheet>
    );
  }

  return (
    <Sheet
      visible={visible}
      onClose={onClose}
      title="Make a new audiobook"
      note="Pick a voice. Carrel reads the book’s text with it, and you can read along."
      closeButton={false}
      footer={
        <>
          <View className="flex-1" />
          <Button label="Cancel" onPress={onClose} />
          <Button
            label="Continue"
            variant="primary"
            disabled={!voice}
            loading={busy}
            onPress={continueToApproval}
          />
        </>
      }
    >
      <ScrollView style={{ maxHeight: height * 0.5 }}>
        {voices.isLoading ? <ActivityIndicator className="py-6" color={colors.primary} /> : null}
        {voices.isError ? (
          <View className="gap-2 px-6 py-2">
            <Text tone="danger">{message(voices.error, 'Couldn’t load the voices.')}</Text>
            <Button label="Try again" size="sm" onPress={() => voices.refetch()} />
          </View>
        ) : null}
        <View accessibilityRole="radiogroup">
          {groups.map((g) => (
            <View key={g.provider} className="pb-2">
              <View className="px-6 pb-1 pt-2">
                <Text variant="group-label" muted accessibilityRole="header">
                  {g.label}
                </Text>
                <Text variant="caption" muted>
                  {`$${Number(g.pricePer1kUsd.toFixed(4))} per 1,000 characters${g.priceIsEstimate ? ' (estimate)' : ''}`}
                </Text>
              </View>
              {g.voices.map((v) => (
                <VoiceRow
                  key={v.id}
                  voice={v}
                  selected={v.id === voiceId}
                  previewing={preview?.id === v.id && !preview.loading}
                  loading={preview?.id === v.id && preview.loading}
                  onSelect={() => setVoiceId(v.id)}
                  onPreview={() => void togglePreview(v)}
                />
              ))}
            </View>
          ))}
        </View>
      </ScrollView>
      <View className="gap-1 px-6 pt-2">
        {error ? (
          <Text variant="caption" tone="danger" accessibilityLiveRegion="polite">
            {error}
          </Text>
        ) : (
          <Text variant="caption" muted>
            A preview is one sentence and costs a fraction of a cent. You see the full cost before
            anything else is spent.
          </Text>
        )}
      </View>
    </Sheet>
  );
}
