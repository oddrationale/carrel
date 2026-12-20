import type { Progress, PutProgressRequest } from '@carrel/shared';
import type { Ctx } from './context.js';
import { notFound, badRequest } from '../lib/http.js';
import { shouldAcceptProgress } from '../lib/progress.js';
import { publish } from '../lib/events.js';

interface Row {
  edition_id: string;
  locator: Progress['locator'];
  fraction: number;
  label: string;
  updated_at: Date;
  device: string | null;
}

function fromRow(r: Row): Progress {
  const p: Progress = {
    editionId: r.edition_id,
    locator: r.locator,
    fraction: Number(r.fraction),
    label: r.label,
    updatedAt: r.updated_at.toISOString(),
  };
  if (r.device) p.device = r.device;
  return p;
}

export async function getProgress(ctx: Ctx, editionId: string): Promise<Progress | null> {
  const [r] = await ctx.sql<Row[]>`select * from progress where edition_id = ${editionId}::uuid`;
  return r ? fromRow(r) : null;
}

/** Last writer by clientUpdatedAt wins; an older write returns the stored progress unchanged. */
export async function putProgress(
  ctx: Ctx,
  editionId: string,
  req: PutProgressRequest,
  device?: string,
): Promise<Progress> {
  const { sql } = ctx;
  const at = new Date(req.clientUpdatedAt);
  if (Number.isNaN(at.getTime())) throw badRequest('clientUpdatedAt must be an ISO time.');
  const [ed] = await sql<
    { id: string; book_id: string }[]
  >`select id, book_id from editions where id = ${editionId}::uuid`;
  if (!ed) throw notFound('Edition not found.');
  const locator = { ...req.locator, editionId };
  let result: Row | undefined;
  await sql.begin(async (tx) => {
    const [existing] = await tx<
      Row[]
    >`select * from progress where edition_id = ${editionId}::uuid for update`;
    if (existing && !shouldAcceptProgress({ updatedAt: existing.updated_at }, at)) {
      result = existing;
      return;
    }
    const [row] = await tx<Row[]>`
      insert into progress (edition_id, locator, fraction, label, updated_at, server_updated_at, device)
      values (${editionId}::uuid, ${tx.json(locator as never)}, ${req.fraction}, ${req.label}, ${at}, now(), ${req.device ?? device ?? null})
      on conflict (edition_id) do update set locator = excluded.locator, fraction = excluded.fraction,
        label = excluded.label, updated_at = excluded.updated_at, server_updated_at = now(), device = excluded.device
      returning *`;
    result = row;
  });
  void publish(sql, { type: 'library', data: { reason: 'progress', bookId: ed.book_id } });
  return fromRow(result!);
}
