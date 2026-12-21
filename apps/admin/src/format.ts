/** Plain-text output for the admin CLI. Pure functions, so they can be tested without a server. */
import type {
  AiSpending,
  BookDetail,
  BookSummary,
  Job,
  Settings,
  StatusResponse,
  VoicesResponse,
} from '@carrel/client';

export const money = (usd: number) => `$${usd.toFixed(2)}`;

/** Small unit prices keep their precision: $0.015, $0.04. */
export const unitPrice = (usd: number) => `$${Number(usd.toFixed(4))}`;

/** First 8 characters of an id, which is enough to pass back to `job` or `book`. */
export const shortId = (id: string) => id.slice(0, 8);

const authorNames = (b: BookSummary) => b.authors.map((a) => a.name).join(', ');

export function formatStatus(s: StatusResponse, url: string): string {
  return `${s.serverName} ${s.version} at ${url}${s.setupNeeded ? ' (setup needed)' : ''}`;
}

export function formatJob(job: Job): string {
  const parts = [shortId(job.id), job.kind, job.status];
  if (job.progress !== undefined) parts.push(`${Math.floor(job.progress * 100)}%`);
  if (job.spentUsd !== undefined) {
    parts.push(
      job.ceilingUsd !== undefined
        ? `${money(job.spentUsd)} of ${money(job.ceilingUsd)}`
        : money(job.spentUsd),
    );
  }
  if (job.minutesLeft !== undefined && job.status === 'running') {
    parts.push(`about ${formatMinutes(job.minutesLeft)} left`);
  }
  let line = `${parts.join('  ')}  ${job.label}`;
  if (job.pauseReason) {
    const why = {
      ceiling: 'reached its ceiling',
      credits: 'OpenRouter is out of credit',
      error: 'the provider failed',
    }[job.pauseReason];
    line += `\n          paused: ${why}`;
    if (job.suggestedCeilingUsd !== undefined) {
      line += ` (a ceiling of ${money(job.suggestedCeilingUsd)} would let it finish)`;
    }
  }
  if (job.error) line += `\n          error: ${job.error}`;
  if (job.finishedAt) line += `\n          finished ${job.finishedAt}`;
  return line;
}

export function formatMinutes(min: number): string {
  const m = Math.max(0, Math.round(min));
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  const rest = m % 60;
  return rest ? `${h} h ${rest} min` : `${h} h`;
}

export function formatJobs(jobs: Job[], active: boolean): string {
  if (!jobs.length) return active ? 'No active jobs.' : 'No jobs.';
  return jobs.map(formatJob).join('\n');
}

export function formatSettings(s: Settings): string {
  const key = s.openrouterKeySet
    ? `set${s.openrouterKeyHint ? ` (${s.openrouterKeyHint})` : ''}${s.openrouterKeyFromEnv ? ', from the server environment' : ''}`
    : 'not set';
  return [
    `AI features:     ${s.aiEnabled ? 'on' : 'off'}`,
    `OpenRouter key:  ${key}`,
    `Monthly limit:   ${money(s.monthlyLimitUsd)}`,
    `Librarian name:  ${s.librarianName}`,
  ].join('\n');
}

export function formatSpending(sp: AiSpending): string {
  const lines = [
    `This month:  ${money(sp.monthUsd)} of ${money(sp.limitUsd)} (${money(sp.leftUsd)} left)`,
  ];
  for (const r of sp.running) {
    lines.push(`Running job ${shortId(r.jobId)}: ${money(r.spentUsd)} of ${money(r.ceilingUsd)}`);
  }
  return lines.join('\n');
}

export function formatVoices(v: VoicesResponse): string {
  if (!v.groups.length) return 'No voices (is AI turned on and the key set?).';
  return v.groups
    .map((g) => {
      const models = g.models
        .map(
          (m) => `${m.name} ${unitPrice(m.pricePer1kUsd)}/1k chars${m.default ? ' (default)' : ''}`,
        )
        .join('; ');
      return (
        `${g.label}: ${g.voices.length} voices${g.priceIsEstimate ? ', estimated prices' : ''}\n` +
        `  ${models}`
      );
    })
    .join('\n');
}

export function formatBooks(books: BookSummary[], total: number): string {
  if (!books.length) return 'No books found.';
  const lines = books.map((b) => {
    const kinds = [b.hasEbook && 'ebook', b.hasAudiobook && 'audio'].filter(Boolean).join('+');
    const who = authorNames(b);
    return `${shortId(b.id)}  ${kinds.padEnd(11)}  ${b.title}${who ? ` · ${who}` : ''}`;
  });
  if (total > books.length) lines.push(`… and ${total - books.length} more`);
  return lines.join('\n');
}

export function formatDuration(ms: number): string {
  return formatMinutes(ms / 60_000);
}

export function formatBook(b: BookDetail): string {
  const lines = [`${b.title}${b.authors.length ? ` · ${authorNames(b)}` : ''}`, `id ${b.id}`];
  lines.push('Editions:');
  for (const e of b.editions) {
    const bits = [shortId(e.id), e.kind, e.format];
    if (e.durationMs) bits.push(formatDuration(e.durationMs));
    if (e.narration) bits.push(`AI narration · ${e.narration.voiceName} (${e.narration.model})`);
    else if (e.narrators.length) bits.push(`read by ${e.narrators.join(', ')}`);
    lines.push(`  ${bits.join('  ')}`);
  }
  if (b.readAlong) {
    const ra = b.readAlong;
    lines.push(
      `Read-along: ${shortId(ra.audioEditionId)} follows ${shortId(ra.ebookEditionId)}, ` +
        `${ra.granularity} sync, ${Math.round(ra.coverage * 100)}% of the text`,
    );
  } else {
    lines.push('Read-along: none');
  }
  if (b.jobs.length) {
    lines.push('Active jobs:');
    for (const j of b.jobs) lines.push(`  ${formatJob(j)}`);
  }
  return lines.join('\n');
}
