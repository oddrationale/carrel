import type { Progress, PutProgressRequest } from '@carrel/shared';
import type { PersonCtx } from './context.js';
import { canSeeEdition, onlyMe, openEdition, ownPlace } from './access.js';
import { badRequest } from '../lib/http.js';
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

export async function getProgress(ctx: PersonCtx, editionId: string): Promise<Progress | null> {
  const [r] = await ctx.sql<Row[]>`
    select * from progress p where p.edition_id = ${editionId}::uuid and ${ownPlace(ctx, 'p')}
      and exists (select 1 from editions e where e.id = p.edition_id and ${canSeeEdition(ctx, 'e')})`;
  return r ? fromRow(r) : null;
}

/** Last writer by clientUpdatedAt wins; an older write returns the stored progress unchanged. */
export async function putProgress(
  ctx: PersonCtx,
  editionId: string,
  req: PutProgressRequest,
  device?: string,
): Promise<Progress> {
  const { sql } = ctx;
  const at = new Date(req.clientUpdatedAt);
  if (Number.isNaN(at.getTime())) throw badRequest('clientUpdatedAt must be an ISO time.');
  // Also in the trash: an app that was offline sends its last place later.
  const ed = await openEdition(ctx, editionId);
  const locator = { ...req.locator, editionId };
  let result: Row | undefined;
  await sql.begin(async (tx) => {
    const [existing] = await tx<Row[]>`
      select * from progress p where p.edition_id = ${editionId}::uuid and ${ownPlace(ctx, 'p')} for update`;
    if (existing && !shouldAcceptProgress({ updatedAt: existing.updated_at }, at)) {
      result = existing;
      return;
    }
    const [row] = await tx<Row[]>`
      insert into progress (user_id, edition_id, locator, fraction, label, updated_at, server_updated_at, device)
      values (${ctx.viewer.userId}::uuid, ${editionId}::uuid, ${tx.json(locator as never)}, ${req.fraction}, ${req.label}, ${at}, now(), ${req.device ?? device ?? null})
      on conflict (user_id, edition_id) do update set locator = excluded.locator, fraction = excluded.fraction,
        label = excluded.label, updated_at = excluded.updated_at, server_updated_at = now(), device = excluded.device
      where progress.updated_at <= excluded.updated_at
      returning *`;
    // Two first writes can both miss the row in the SELECT above. The upsert also checks its time.
    [result] = row
      ? [row]
      : await tx<Row[]>`
      select * from progress p where p.edition_id = ${editionId}::uuid and ${ownPlace(ctx, 'p')}`;
  });
  void publish(
    sql,
    { type: 'library', data: { reason: 'progress', bookId: ed.book_id } },
    onlyMe(ctx),
  );
  return fromRow(result!);
}
