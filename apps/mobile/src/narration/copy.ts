import type { Job } from '@carrel/client';

import { aboutDuration, usd, usdLimit } from '@/lib/format';

/** Settings → Librarian caption when AI is on (wiki: Design-decisions). */
export const AI_ON_CAPTION =
  'You approve audiobook costs first. Chats and AI-made cards use your monthly budget.';

/** "12% · $0.70 so far · up to $7 · about 20 minutes left" */
export function jobCaption(job: Job): string {
  const parts: string[] = [];
  const pct = Math.round((job.progress ?? 0) * 100);
  if (job.status === 'queued' && !job.spentUsd) parts.push('Starting');
  else parts.push(`${pct}%`);
  if (job.spentUsd !== undefined) parts.push(`${usd(job.spentUsd)} so far`);
  if (job.ceilingUsd !== undefined) parts.push(`up to ${usdLimit(job.ceilingUsd)}`);
  if (job.status === 'running' && job.minutesLeft !== undefined && job.minutesLeft > 0)
    parts.push(`${aboutDuration(job.minutesLeft)} left`);
  return parts.join(' · ');
}

/** The ceiling to offer when a job paused at its ceiling: the server's suggestion, else double. */
export function nextCeiling(job: Job): number {
  if (job.suggestedCeilingUsd && job.suggestedCeilingUsd > (job.spentUsd ?? 0))
    return job.suggestedCeilingUsd;
  return Math.max(Math.ceil((job.spentUsd ?? 0) + 1), Math.ceil((job.ceilingUsd ?? 1) * 2));
}
