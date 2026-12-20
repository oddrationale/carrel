import type { Job } from '@carrel/client';
import { View } from 'react-native';

import { useSettings, useSpending } from '@/api/queries';
import { Button } from '@/components/Button';
import { Sheet } from '@/components/Sheet';
import { Text } from '@/components/Text';
import { usd, usdLimit } from '@/lib/format';

import { nextCeiling } from './copy';
import { Callout, CostHero } from './parts';

/** Stop confirmation (prototype sheet.stopJob): "Keep going" is primary, "Stop" danger-outlined. */
export function StopJobSheet({
  job,
  hasOtherAudiobook,
  visible,
  busy,
  error,
  onKeepGoing,
  onStop,
}: {
  job: Job | null;
  hasOtherAudiobook: boolean;
  visible: boolean;
  busy: boolean;
  error: string | null;
  onKeepGoing: () => void;
  onStop: () => void;
}) {
  const pct = Math.round((job?.progress ?? 0) * 100);
  return (
    <Sheet
      visible={visible && !!job}
      onClose={onKeepGoing}
      title="Stop making the audiobook?"
      note={`${pct}% complete. Stopping discards the new audio, and the ${usd(job?.spentUsd ?? 0)} already spent isn’t refunded.${hasOtherAudiobook ? ' Your existing audiobook stays.' : ''}`}
      closeButton={false}
      footer={
        <>
          <View style={{ flex: 1 }}>
            <Button label="Stop" variant="danger-outline" block loading={busy} onPress={onStop} />
          </View>
          <View style={{ flex: 1 }}>
            <Button label="Keep going" variant="primary" block onPress={onKeepGoing} />
          </View>
        </>
      }
    >
      {error ? (
        <Text variant="caption" tone="danger" className="px-6">
          {error}
        </Text>
      ) : null}
    </Sheet>
  );
}

/** Paused at the ceiling: approve a new one (same shape as the approval sheet). */
export function CeilingSheet({
  job,
  visible,
  busy,
  error,
  onCancel,
  onApprove,
}: {
  job: Job | null;
  visible: boolean;
  busy: boolean;
  error: string | null;
  onCancel: () => void;
  onApprove: (ceilingUsd: number) => void;
}) {
  const spending = useSpending(visible);
  const settings = useSettings();
  if (!job) return null;
  const next = nextCeiling(job);
  const spent = job.spentUsd ?? 0;
  const pct = Math.round((job.progress ?? 0) * 100);
  const left = spending.data?.leftUsd;
  const limit = settings.data?.monthlyLimitUsd;
  const over = left !== undefined && next - spent > left;
  return (
    <Sheet
      visible={visible}
      onClose={onCancel}
      title="Keep making the audiobook?"
      note={`It’s ${pct}% done and has spent ${usd(spent)}. Carrel paused it at the ${job.ceilingUsd !== undefined ? `${usdLimit(job.ceilingUsd)} ` : ''}ceiling you approved rather than spend more.`}
      closeButton={false}
      footer={
        <>
          <View style={{ flex: 1 }}>
            <Button label="Cancel" block onPress={onCancel} />
          </View>
          <View style={{ flex: 1.4 }}>
            <Button
              label={`Approve up to ${usdLimit(next)}`}
              variant="primary"
              block
              loading={busy}
              onPress={() => onApprove(next)}
            />
          </View>
        </>
      }
    >
      <View className="gap-4 px-6 pt-2">
        <CostHero
          overline="NEW CEILING"
          amount={`Up to ${usdLimit(next)}`}
          caption={`In all, including the ${usd(spent)} already spent. About ${usd(Math.max(0, next - spent))} more at most.`}
        />
        {over ? (
          <Callout kind="warn">
            {`That’s over your ${limit !== undefined ? `${usdLimit(limit)} ` : ''}monthly limit (${usd(left ?? 0)} left). Approving lets this one job spend up to ${usdLimit(next)}. If it would cost more, Carrel stops and asks again.`}
          </Callout>
        ) : (
          <Text variant="caption" muted>
            {`If it would cost more than ${usdLimit(next)}, Carrel stops and asks again.`}
          </Text>
        )}
        {error ? (
          <Text variant="caption" tone="danger">
            {error}
          </Text>
        ) : null}
      </View>
    </Sheet>
  );
}
