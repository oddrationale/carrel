/**
 * One monthly spending total (the sum of ai_usage this calendar month) feeds Settings, the approval
 * sheet and Stop. Paid requests write their usage as they happen; a job's spent_usd is the sum of its rows.
 */
import type { AiSpending } from '@carrel/shared';
import type postgres from 'postgres';
import type { Ctx } from '../context.js';
import { HttpError } from '../../lib/http.js';
import { log } from '../../lib/log.js';
import { roundUsd } from '../../lib/narration-text.js';
import type { OpenRouterClient } from './openrouter.js';

export const DEFAULT_MONTHLY_LIMIT_USD = 10;

export async function monthlyLimitUsd(sql: postgres.Sql): Promise<number> {
  const [row] = await sql<
    { value: unknown }[]
  >`select value from settings where key = 'monthlyLimitUsd'`;
  const v = Number(row?.value);
  return row && Number.isFinite(v) && v >= 0 ? v : DEFAULT_MONTHLY_LIMIT_USD;
}

export async function monthUsd(sql: postgres.Sql): Promise<number> {
  const [r] = await sql<{ n: number }[]>`
    select coalesce(sum(cost_usd), 0)::float8 as n from ai_usage where at >= date_trunc('month', now())`;
  return roundUsd(r?.n ?? 0);
}

export async function getSpending(ctx: Ctx): Promise<AiSpending> {
  const [month, limit] = await Promise.all([monthUsd(ctx.sql), monthlyLimitUsd(ctx.sql)]);
  const running = await ctx.sql<{ id: string; spent_usd: number; ceiling_usd: number | null }[]>`
    select id, spent_usd, ceiling_usd from jobs
    where kind = 'narration' and status in ('queued', 'running', 'paused') order by created_at`;
  return {
    monthUsd: month,
    limitUsd: limit,
    leftUsd: roundUsd(Math.max(0, limit - month)),
    running: running.map((r) => ({
      jobId: r.id,
      spentUsd: roundUsd(r.spent_usd),
      ceilingUsd: r.ceiling_usd ?? 0,
    })),
  };
}

/** Quick requests (previews, chats, AI-made cards) stop at the monthly limit. */
export async function assertWithinMonthlyLimit(ctx: Ctx): Promise<void> {
  const [month, limit] = await Promise.all([monthUsd(ctx.sql), monthlyLimitUsd(ctx.sql)]);
  if (month >= limit) {
    throw new HttpError(
      402,
      'monthly_limit',
      `You’ve reached your $${limit} monthly limit. Raise it in Settings to keep going.`,
    );
  }
}

export interface UsageInput {
  kind: string;
  jobId?: string | null;
  model: string;
  characters: number;
  costUsd: number;
  generationId?: string | null;
}

/** Record a charge now (characters × price) and add it to the job's spent total. Returns the row id. */
export async function recordUsage(sql: postgres.Sql, u: UsageInput): Promise<number> {
  const cost = roundUsd(u.costUsd);
  const [row] = await sql<{ id: number }[]>`
    insert into ai_usage (kind, job_id, model, characters, cost_usd, cost_source, generation_id)
    values (${u.kind}, ${u.jobId ?? null}, ${u.model}, ${u.characters}, ${cost}, 'computed', ${u.generationId ?? null})
    returning id`;
  if (u.jobId)
    await sql`update jobs set spent_usd = spent_usd + ${cost} where id = ${u.jobId}::uuid`;
  return row!.id;
}

/** Replace a computed charge with the cost OpenRouter reports (and fix the job's total by the difference). */
export async function applyReportedCost(
  sql: postgres.Sql,
  usageId: number,
  reported: number,
): Promise<void> {
  const cost = roundUsd(reported);
  await sql.begin(async (tx) => {
    const q = tx as unknown as postgres.Sql;
    const [old] = await q<{ cost_usd: number; job_id: string | null }[]>`
      select cost_usd, job_id from ai_usage where id = ${usageId} for update`;
    if (!old) return;
    await q`update ai_usage set cost_usd = ${cost}, cost_source = 'reported' where id = ${usageId}`;
    const delta = roundUsd(cost - old.cost_usd);
    if (old.job_id && delta !== 0)
      await q`update jobs set spent_usd = spent_usd + ${delta} where id = ${old.job_id}::uuid`;
  });
}

const pending = new Set<Promise<void>>();

/** Look the reported cost up in the background (stats appear a moment after the request). */
export function reconcileLater(
  sql: postgres.Sql,
  api: OpenRouterClient,
  usageId: number,
  generationId: string | undefined,
): void {
  if (!generationId) return;
  const p = (async () => {
    for (const wait of [700, 1500, 3000, 6000, 12000]) {
      await new Promise((r) => setTimeout(r, wait));
      try {
        const cost = await api.generationCost(generationId);
        if (cost !== null) {
          await applyReportedCost(sql, usageId, cost);
          return;
        }
      } catch (e) {
        log.debug('generation cost lookup failed', { error: String(e) });
      }
    }
    log.info('OpenRouter cost not available; kept characters × price', { generationId });
  })().finally(() => pending.delete(p));
  pending.add(p);
}

/** Wait for background cost lookups (tests, shutdown). */
export async function flushCostLookups(): Promise<void> {
  while (pending.size) await Promise.allSettled([...pending]);
}
