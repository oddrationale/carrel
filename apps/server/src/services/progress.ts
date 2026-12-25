import type { Progress, PutProgressRequest } from '@carrel/shared';
import type { PersonCtx } from './context.js';
import { canSeeEdition, onlyMe, openEdition, ownPlace } from './access.js';
import { badRequest, conflict, notFound } from '../lib/http.js';
import { shouldAcceptProgress } from '../lib/progress.js';
import { publish } from '../lib/events.js';

interface Row {
  edition_id: string;
  locator: Progress['locator'];
  fraction: number;
  label: string;
  updated_at: Date;
  server_updated_at: Date;
  device: string | null;
}

/** (From before the server looked at the clock, a place could have a time that was still to come.) */
const timeOf = (r: Row) =>
  r.updated_at < r.server_updated_at ? r.updated_at : r.server_updated_at;

function fromRow(r: Row): Progress {
  const p: Progress = {
    editionId: r.edition_id,
    locator: r.locator,
    fraction: Number(r.fraction),
    label: r.label,
    updatedAt: timeOf(r).toISOString(),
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

/** The edition was removed after it was looked up: the same answer as when it was gone before. */
function goneMeanwhile(e: { code?: string; constraint_name?: string }): never {
  if (e.code === '23503' && e.constraint_name === 'progress_edition_id_editions_id_fk')
    throw notFound('Edition not found.');
  throw e;
}

/** The place reached last wins, by the time the person moved; an older write returns the stored progress unchanged. */
export async function putProgress(
  ctx: PersonCtx,
  editionId: string,
  req: PutProgressRequest,
  device?: string,
): Promise<Progress> {
  const { sql } = ctx;
  const moved = new Date(req.clientUpdatedAt);
  if (Number.isNaN(moved.getTime())) throw badRequest('clientUpdatedAt must be an ISO time.');
  // An app keeps what it couldn't send, and by then someone else can have signed in there.
  if (req.userId && req.userId !== ctx.viewer.userId)
    throw conflict('This place belongs to another account.', 'other_person');
  // Nobody has moved later than now. (A clock that is fast would win over every other device.)
  const at = new Date(Math.min(moved.getTime(), Date.now()));
  // Also in the trash: an app that was offline sends its last place later.
  const ed = await openEdition(ctx, editionId);
  const locator = { ...req.locator, editionId };
  let result: Row | undefined;
  const saved = sql.begin(async (tx) => {
    const [existing] = await tx<Row[]>`
      select * from progress p where p.edition_id = ${editionId}::uuid and ${ownPlace(ctx, 'p')} for update`;
    if (existing && !shouldAcceptProgress({ updatedAt: timeOf(existing) }, at)) {
      result = existing;
      return;
    }
    const [row] = await tx<Row[]>`
      insert into progress (user_id, edition_id, locator, fraction, label, updated_at, server_updated_at, device)
      values (${ctx.viewer.userId}::uuid, ${editionId}::uuid, ${tx.json(locator as never)}, ${req.fraction}, ${req.label}, ${at}, now(), ${req.device ?? device ?? null})
      on conflict (user_id, edition_id) do update set locator = excluded.locator, fraction = excluded.fraction,
        label = excluded.label, updated_at = excluded.updated_at, server_updated_at = now(), device = excluded.device
      where least(progress.updated_at, progress.server_updated_at) <= excluded.updated_at
      returning *`;
    // Two first writes can both miss the row in the SELECT above. The upsert also checks its time.
    [result] = row
      ? [row]
      : await tx<Row[]>`
      select * from progress p where p.edition_id = ${editionId}::uuid and ${ownPlace(ctx, 'p')}`;
  });
  await saved.catch(goneMeanwhile);
  void publish(
    sql,
    { type: 'library', data: { reason: 'progress', bookId: ed.book_id } },
    onlyMe(ctx),
  );
  return fromRow(result!);
}
