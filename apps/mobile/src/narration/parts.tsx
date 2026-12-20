import type { Job } from '@carrel/client';
import type { ReactNode } from 'react';
import { View } from 'react-native';

import { Button } from '@/components/Button';
import { Icon } from '@/components/Icon';
import { ProgressBar } from '@/components/ProgressBar';
import { Text } from '@/components/Text';
import { usd, usdLimit } from '@/lib/format';
import { useTheme } from '@/theme/ThemeProvider';

import { jobCaption, nextCeiling } from './copy';

/** Prototype `.callout.warn` (tinted, warning icon) and `.callout.info` (muted text with an info icon). */
export function Callout({ kind, children }: { kind: 'warn' | 'info'; children: ReactNode }) {
  const { colors } = useTheme();
  const warn = kind === 'warn';
  return (
    <View
      className={`flex-row items-start gap-3 rounded-md ${warn ? 'px-4 py-3' : 'py-1'}`}
      style={warn ? { backgroundColor: `${colors.warning}1f` } : undefined}
      accessibilityRole={warn ? 'alert' : undefined}
    >
      <View style={{ marginTop: 1 }}>
        <Icon
          name={warn ? 'alert' : 'info'}
          size={18}
          color={warn ? colors.warning : colors['text-muted']}
        />
      </View>
      <Text variant="caption" muted={!warn} className="flex-1">
        {children}
      </Text>
    </View>
  );
}

/** Prototype `.cost-hero`: overline, the big amount, a caption. */
export function CostHero({
  overline,
  amount,
  caption,
}: {
  overline: string;
  amount: string;
  caption?: string;
}) {
  return (
    <View className="gap-1 rounded-lg bg-surface-2 p-4">
      <Text variant="label" muted style={{ letterSpacing: 0.6 }}>
        {overline}
      </Text>
      <Text
        variant="display"
        style={{ fontSize: 34, lineHeight: 40, fontWeight: '600', letterSpacing: -0.7 }}
      >
        {amount}
      </Text>
      {caption ? (
        <Text variant="caption" muted>
          {caption}
        </Text>
      ) : null}
    </View>
  );
}

/**
 * Tonal job card (prototype `.jobcard`): "Making a new audiobook / 12% · $0.70 so far · up to $7 ·
 * about 20 minutes left", Stop, and a progress bar. Paused at the ceiling, it asks to approve more.
 */
export function JobCard({
  job,
  stopping,
  onStop,
  onApproveMore,
  onResume,
}: {
  job: Job;
  stopping?: boolean;
  onStop: () => void;
  onApproveMore: () => void;
  /** Paused because OpenRouter ran out of credit or failed: carry on with the same ceiling. */
  onResume?: () => void;
}) {
  const { colors } = useTheme();
  const paused = job.status === 'paused';
  const stalled = paused && (job.pauseReason === 'credits' || job.pauseReason === 'error');
  const title = stopping
    ? 'Stopping…'
    : paused
      ? job.pauseReason === 'credits'
        ? 'Paused: OpenRouter is out of credit'
        : job.pauseReason === 'error'
          ? 'Paused: the voice service had a problem'
          : job.pauseReason === 'ceiling' && job.ceilingUsd !== undefined
            ? `Paused at your ${usdLimit(job.ceilingUsd)} ceiling`
            : 'Paused'
      : 'Making a new audiobook';
  const done = `${Math.round((job.progress ?? 0) * 100)}% · ${usd(job.spentUsd ?? 0)} spent.`;
  const caption = !paused
    ? jobCaption(job)
    : job.pauseReason === 'credits'
      ? `${done} Add credit to your OpenRouter account, then resume. The audio made so far is kept.`
      : job.pauseReason === 'error'
        ? `${done} It said: “${job.error ?? 'Something went wrong'}”. The audio made so far is kept.`
        : `${done} Finishing needs up to ${usdLimit(nextCeiling(job))} in all.`;
  return (
    <View
      className="gap-2 rounded-lg bg-tonal px-4 py-3"
      accessibilityRole="summary"
      accessibilityLiveRegion="polite"
    >
      <View className="flex-row items-center gap-3">
        <Icon name="wave" size={22} color={colors.primary} />
        <View className="min-w-0 flex-1">
          <Text variant="body-strong">{title}</Text>
          <Text variant="caption" muted>
            {caption}
          </Text>
        </View>
        {!stopping && !paused ? (
          <Button label="Stop" variant="text" size="sm" className="-mr-2" onPress={onStop} />
        ) : null}
      </View>
      <ProgressBar value={job.progress ?? 0} />
      {paused && !stopping ? (
        <View className="flex-row flex-wrap justify-end gap-2 pt-1">
          <Button label="Stop" variant="text" size="sm" onPress={onStop} />
          {stalled ? (
            <Button
              label={job.pauseReason === 'credits' ? 'Resume' : 'Try again'}
              variant="primary"
              size="sm"
              disabled={!onResume}
              onPress={onResume}
            />
          ) : (
            <Button
              label={`Approve up to ${usdLimit(nextCeiling(job))}`}
              variant="primary"
              size="sm"
              onPress={onApproveMore}
            />
          )}
        </View>
      ) : null}
    </View>
  );
}
