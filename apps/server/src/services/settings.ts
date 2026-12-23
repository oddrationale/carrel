import type { Settings, PatchSettingsRequest } from '@carrel/shared';
import type { PersonCtx } from './context.js';
import { ownSetting } from './access.js';
import { setTimeZone, timeZoneOf } from './study-day.js';

export const DEFAULT_SETTINGS: Settings = { newCardsPerDay: 20, theme: 'system' };

export async function getSettings(ctx: PersonCtx): Promise<Settings> {
  const rows = await ctx.sql<{ key: string; value: unknown }[]>`
    select st.key, st.value from user_settings st where ${ownSetting(ctx, 'st')}`;
  const s: Settings = { ...DEFAULT_SETTINGS };
  for (const r of rows) {
    if (r.key === 'newCardsPerDay' && (r.value === 10 || r.value === 20 || r.value === 30))
      s.newCardsPerDay = r.value;
    if (r.key === 'theme' && (r.value === 'system' || r.value === 'light' || r.value === 'dark'))
      s.theme = r.value;
  }
  const timeZone = await timeZoneOf(ctx);
  if (timeZone) s.timeZone = timeZone;
  return s;
}

export async function patchSettings(
  ctx: PersonCtx,
  patch: PatchSettingsRequest,
): Promise<Settings> {
  const entries: [string, unknown][] = [];
  if (patch.newCardsPerDay !== undefined) entries.push(['newCardsPerDay', patch.newCardsPerDay]);
  if (patch.theme !== undefined) entries.push(['theme', patch.theme]);
  for (const [key, value] of entries)
    await ctx.sql`
      insert into user_settings (user_id, key, value, updated_at)
      values (${ctx.viewer.userId}::uuid, ${key}, ${ctx.sql.json(value as never)}, now())
      on conflict (user_id, key) do update set value = excluded.value, updated_at = now()`;
  if (patch.timeZone) await setTimeZone(ctx, patch.timeZone);
  if (patch.deviceTimeZone) await setTimeZone(ctx, patch.deviceTimeZone, { first: true });
  return getSettings(ctx);
}
