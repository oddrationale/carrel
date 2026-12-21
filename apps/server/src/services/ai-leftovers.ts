/**
 * Carrel used to narrate books itself through OpenRouter. It makes no AI calls anymore; agents do
 * that work over MCP. What's left: the spending history, a saved key the owner can still remove,
 * and answers for installed apps that still show the old screens.
 */
import type { AiSpending, Job } from '@carrel/shared';
import type { Ctx } from './context.js';
import { badRequest, HttpError, notFound } from '../lib/http.js';
import { getJob } from './sources.js';
import { cancelLibraryJob } from './library-jobs.js';

export const DEFAULT_MONTHLY_LIMIT_USD = 10;
const KEY_SETTING = 'openrouterKey';

/** 410 for everything that used to start or pay for AI work. */
export const narrationGone = () =>
  new HttpError(
    410,
    'narration_removed',
    'Carrel no longer makes audiobooks itself. The ones you have keep working.',
  );

const usd = (n: number) => Math.round(n * 1e6) / 1e6;

export async function getSpending(ctx: Ctx): Promise<AiSpending> {
  const [month] = await ctx.sql<{ n: number }[]>`
    select coalesce(sum(cost_usd), 0)::float8 as n from ai_usage where at >= date_trunc('month', now())`;
  const [row] = await ctx.sql<{ value: unknown }[]>`
    select value from settings where key = 'monthlyLimitUsd'`;
  const v = Number(row?.value);
  const limitUsd = row && Number.isFinite(v) && v >= 0 ? v : DEFAULT_MONTHLY_LIMIT_USD;
  const monthUsd = usd(month?.n ?? 0);
  return { monthUsd, limitUsd, leftUsd: usd(Math.max(0, limitUsd - monthUsd)), running: [] };
}

/** Whether an OpenRouter key saved by an earlier version is still here (encrypted, unused). */
export async function savedKey(ctx: Ctx): Promise<{ set: boolean; hint?: string }> {
  const [row] = await ctx.sql<{ value: { hint?: unknown } | null }[]>`
    select value from settings where key = ${KEY_SETTING}`;
  if (!row) return { set: false };
  const hint = row.value?.hint;
  return typeof hint === 'string' ? { set: true, hint } : { set: true };
}

export async function deleteSavedKey(ctx: Ctx): Promise<void> {
  await ctx.sql`delete from settings where key in (${KEY_SETTING}, 'aiEnabled')`;
}

/** Stop a job. Only an addition that hasn't started can be stopped. */
export async function cancelJob(ctx: Ctx, jobId: string): Promise<Job> {
  const job = await getJob(ctx, jobId);
  if (!job) throw notFound('Job not found.');
  if (['done', 'failed', 'cancelled'].includes(job.status)) return job;
  if (job.kind !== 'import') throw badRequest('This job can’t be stopped.', 'not_cancellable');
  return cancelLibraryJob(ctx, jobId);
}
