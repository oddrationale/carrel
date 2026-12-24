/**
 * What the trial of `run_read_operation` counts, to decide by whether it stays: which operations ran, and what was
 * looked for and not found. It keeps numbers per day for the whole server, never who it was, which book, or what an
 * agent wrote: of that only the words on the list below, which are about apps in general, each counted by itself.
 *
 * They are rows of `settings`, so that no table comes and goes with the trial. `agent-reads` on the server shows them.
 */
import type { AppCtx, PersonCtx, SystemCtx } from './context.js';
import { log } from '../lib/log.js';

const KEPT_DAYS = 90;
const PREFIX = 'agent-reads:';

/** What people might miss, in general words. Any other word is only counted as one. */
const GENERAL = new Set(
  (
    'activity alert annotation audio backup bookmark calendar category change comment cost cover daily date day ' +
    'device dictionary disk download duplicate event export favorite favourite filter finished format genre goal ' +
    'highlight history hour image import isbn label language length listening log mark minute month monthly ' +
    'narrator notification page pace photo picture place position preference price progress publisher quality rating ' +
    'reading recommendation reminder review saved setting sharing size speed statistic stats storage streak study ' +
    'subject tag theme time timer today translator undo unread usage vocabulary week weekly wishlist year yearly'
  ).split(' '),
);
const OTHER = 'something else';

/** Words of a request without their endings, near enough: “statistics” and “statistic” are one. */
export const wordsOf = (s: string): string[] => [
  ...new Set(
    (s.toLowerCase().match(/[a-z]+/g) ?? [])
      .filter((w) => w.length > 2)
      .map((w) =>
        w
          .replace(/ies$/, 'y')
          .replace(/([^s])s$/, '$1')
          .replace(/(..)(ing|ed)$/, '$1'),
      )
      .filter((w) => w.length > 2),
  ),
];
const GENERAL_WORDS = new Map([...GENERAL].map((w) => [wordsOf(w)[0] ?? w, w]));

async function add(app: AppCtx, what: string[]) {
  const day = new Date().toISOString().slice(0, 10);
  const keys = what.map((w) => `${PREFIX}${day}:${w}`).sort();
  await app.sql`
    insert into settings (key, value) select k, '1'::jsonb from unnest(${keys}::text[]) k
    on conflict (key) do update set value = to_jsonb(settings.value::int + 1), updated_at = now()`.catch(
    (e) => log.warn('could not count an operation', { error: String(e) }),
  );
}

export const countRun = (ctx: PersonCtx, operation: string) => add(ctx, [`ran:${operation}`]);

/** Those of these words that may be kept */
export const generalWords = (words: string[]): string[] =>
  words.flatMap((w) => GENERAL_WORDS.get(w) ?? []);

export function countMissed(ctx: PersonCtx, general: string[]) {
  return add(
    ctx,
    (general.length ? general : [OTHER]).map((w) => `missed:${w}`),
  );
}

/** The numbers of all the days that are kept, the largest first. */
export async function readCounts(ctx: SystemCtx) {
  const rows = await ctx.sql<{ kind: string; what: string; n: number }[]>`
    select split_part(key, ':', 3) as kind, split_part(key, ':', 4) as what, sum(value::int)::int as n from settings
    where key like ${`${PREFIX}%`} group by 1, 2 order by n desc, what`;
  const of = (kind: string) =>
    rows.filter((r) => r.kind === kind).map(({ what, n }) => ({ what, n }));
  return { ran: of('ran'), missed: of('missed') };
}

export async function pruneCounts(ctx: SystemCtx) {
  await ctx.sql`
    delete from settings where key like ${`${PREFIX}%`} and updated_at < now() - make_interval(days => ${KEPT_DAYS})`;
}
