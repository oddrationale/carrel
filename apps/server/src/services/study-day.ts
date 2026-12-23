/**
 * Whose midnight starts a person's study day: new cards a day, today's reviews and the days in statistics go by it.
 *
 * Someone's time zone is a setting of theirs, first set by the first device they use. Until then their days are the
 * server's (`TZ`). When it changes, the day they are in goes on until the next midnight in the new zone, so what they
 * did today stays today's: changing it takes no new cards away and gives none twice.
 */
import { dayIn, deviceTimeZone, knownTimeZone, startOfDay } from '@carrel/shared';
import { ownSetting } from './access.js';
import type { PersonCtx } from './context.js';

const KEY = 'timeZone';

/** As stored in user_settings. */
interface Chosen {
  zone: string;
  /** When it was chosen, and when the day it was then had started. */
  since: string;
  dayStart: string;
}

export interface StudyDay {
  zone: string;
  /** "2026-12-23" */
  today: string;
  start: Date;
}

async function chosen(ctx: PersonCtx): Promise<Chosen | undefined> {
  const [row] = await ctx.sql<{ value: Chosen }[]>`
    select st.value from user_settings st where st.key = ${KEY} and ${ownSetting(ctx, 'st')}`;
  // (An older Node may not know a zone that a newer one took.)
  return knownTimeZone(row?.value.zone) ? row!.value : undefined;
}

/** The viewer's time zone, if one of their devices said so. */
export const timeZoneOf = async (ctx: PersonCtx): Promise<string | undefined> =>
  (await chosen(ctx))?.zone;

export async function studyDay(ctx: PersonCtx, now: Date): Promise<StudyDay> {
  const c = await chosen(ctx);
  const zone = c?.zone ?? deviceTimeZone() ?? 'UTC';
  const today = dayIn(zone, now);
  const midnight = startOfDay(zone, today);
  const since = c && new Date(c.since);
  const goesOn = since && midnight < since && since <= now;
  return { zone, today, start: goesOn ? new Date(c.dayStart) : midnight };
}

/** `first`: only for someone who has none yet, also when two devices ask at once. */
export async function setTimeZone(
  ctx: PersonCtx,
  zone: string,
  { first = false, now = new Date() } = {},
): Promise<void> {
  const value: Chosen = {
    zone: knownTimeZone(zone)!,
    since: now.toISOString(),
    dayStart: (await studyDay(ctx, now)).start.toISOString(),
  };
  await ctx.sql`
    insert into user_settings (user_id, key, value, updated_at)
    values (${ctx.viewer.userId}::uuid, ${KEY}, ${ctx.sql.json(value as never)}, now())
    on conflict (user_id, key) ${first ? ctx.sql`do nothing` : ctx.sql`do update set value = excluded.value, updated_at = now()`}`;
}
