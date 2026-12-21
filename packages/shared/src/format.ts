const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

/**
 * Compact interval label for grade buttons: "10 min", "5 h", "1 day", "3 days", "2 mo", "1.5 yr".
 */
export function formatInterval(ms: number): string {
  const v = Math.max(0, ms);
  if (v < HOUR) return `${Math.max(1, Math.round(v / MIN))} min`;
  if (v < DAY) return `${Math.round(v / HOUR)} h`;
  const days = Math.round(v / DAY);
  if (days < 30) return days === 1 ? '1 day' : `${days} days`;
  if (days < 365) return `${Math.round(days / 30)} mo`;
  const years = Math.round((days / 365) * 10) / 10;
  return `${years} yr`;
}

/**
 * Longer label for captions: "10 minutes", "2 hours", "3 days".
 */
export function formatDurationLabel(ms: number): string {
  const v = Math.max(0, ms);
  const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;
  if (v < HOUR) return plural(Math.max(1, Math.round(v / MIN)), 'minute');
  if (v < DAY) return plural(Math.round(v / HOUR), 'hour');
  return plural(Math.round(v / DAY), 'day');
}

/**
 * Whether study stats have a "remembered" figure to show. It needs reviews of cards that were
 * already in the review state; until then clients show "–". Older servers don't send
 * `retentionSamples`, so fall back to hiding 0.
 */
export function hasRetention(stats: { retention30d: number; retentionSamples?: number }): boolean {
  return stats.retentionSamples === undefined ? stats.retention30d > 0 : stats.retentionSamples > 0;
}
