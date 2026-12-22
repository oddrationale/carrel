/** Plain-text output for the admin CLI. Pure functions, so they can be tested without a server. */
import type {
  Backup,
  BackupsResponse,
  StorageStatus,
  TrashResponse,
  AccessToken,
  AiSpending,
  TokenActivityItem,
  BookDetail,
  BookSummary,
  Job,
  Settings,
  StatusResponse,
} from '@carrel/client';

export const money = (usd: number) => `$${usd.toFixed(2)}`;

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
  const key = `saved earlier${s.openrouterKeyHint ? ` (${s.openrouterKeyHint})` : ''}, not used`;
  return [
    `New cards a day:  ${s.newCardsPerDay}`,
    `Librarian name:   ${s.librarianName}`,
    ...(s.openrouterKeySet ? [`OpenRouter key:   ${key}`] : []),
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

export function formatTokens(tokens: AccessToken[]): string {
  if (!tokens.length) return 'No access tokens.';
  return tokens
    .map((t) => {
      const used = t.lastUsedAt
        ? `last used ${t.lastUsedAt.slice(0, 16).replace('T', ' ')}${t.lastClient ? ` by ${t.lastClient}` : ''}`
        : 'not used yet';
      return `${shortId(t.id)}  ${t.name}  ${t.scope === 'write' ? 'read and write' : 'read only'}, ${used}`;
    })
    .join('\n');
}

export function formatActivity(items: TokenActivityItem[]): string {
  if (!items.length) return 'No changes by agents.';
  return items
    .map(
      (a) =>
        `${a.createdAt.slice(0, 16).replace('T', ' ')}  ${a.client ?? a.tokenName}: ${a.summary}${a.bookTitle ? ` (${a.bookTitle})` : ''}`,
    )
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

export function formatBytes(n: number): string {
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let v = n;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${i === 0 || v >= 100 ? Math.round(v) : v.toFixed(1)} ${units[i]}`;
}

const when = (iso: string) => iso.replace('T', ' ').replace(/:\d\d(\.\d+)?Z$/, ' UTC');

export function formatBackup(b: Backup, offsite: boolean): string {
  const bits = [shortId(b.id), when(b.createdAt), b.kind.padEnd(6), b.status];
  if (b.sizeBytes) bits.push(formatBytes(b.sizeBytes));
  if (b.status === 'done' && offsite)
    bits.push(b.uploaded ? 'copied off the server' : 'NOT copied off the server');
  let line = bits.join('  ');
  if (b.error) line += `\n          error: ${b.error}`;
  if (b.uploadError) line += `\n          upload: ${b.uploadError}`;
  return line;
}

export function formatBackups(r: BackupsResponse): string {
  const lines = [
    `Schedule: ${r.schedule ?? 'off'} · keeps ${r.keepDaily} daily and ${r.keepWeekly} weekly`,
    `Off-server copies: ${r.offsite ? 'on (S3-compatible bucket)' : 'off (backups are only on the server)'}`,
    '',
  ];
  if (!r.items.length) lines.push('No backups yet.');
  for (const b of r.items) lines.push(formatBackup(b, r.offsite));
  return lines.join('\n');
}

export function formatStorage(s: StorageStatus): string {
  const gb = (n: number) => `${(n / 1e9).toFixed(1)} GB`;
  const files = (n: { files: number; bytes: number }) =>
    `${n.files} ${n.files === 1 ? 'file' : 'files'}, ${gb(n.bytes)}`;
  const { freeBytes, totalBytes } = s.disk;
  return [
    ...(s.kind === 'bucket' || s.bucket.files ? [`In the bucket: ${files(s.bucket)}`] : []),
    `On disk: ${files(s.disk)}${s.kind === 'bucket' && s.disk.files ? ' (waiting to move to the bucket)' : ''}`,
    ...(freeBytes !== undefined && totalBytes !== undefined
      ? [`Free on disk: ${gb(freeBytes)} of ${gb(totalBytes)}`]
      : []),
  ].join('\n');
}

export function formatTrash(t: TrashResponse): string {
  const head =
    t.days > 0
      ? `Books stay in the trash for ${t.days} days.`
      : 'The trash never empties on its own.';
  if (!t.items.length) return `${head}\nThe trash is empty.`;
  return [
    head,
    ...t.items.map(
      (b) =>
        `${shortId(b.id)}  ${b.title}${b.authors.length ? ` · ${authorNames(b)}` : ''}  (trashed ${when(b.trashedAt)}${b.deleteAfter ? `, deleted for good after ${when(b.deleteAfter)}` : ''})`,
    ),
  ].join('\n');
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
