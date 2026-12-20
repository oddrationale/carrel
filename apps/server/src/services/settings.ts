import type { Settings, PatchSettingsRequest } from '@carrel/shared';
import type { Ctx } from './context.js';

export const DEFAULT_SETTINGS: Settings = {
  librarianName: 'Carrel',
  aiEnabled: false,
  newCardsPerDay: 20,
  theme: 'system',
};

export async function getSettings(ctx: Ctx): Promise<Settings> {
  const rows = await ctx.sql<{ key: string; value: unknown }[]>`select key, value from settings`;
  const s: Settings = { ...DEFAULT_SETTINGS };
  for (const r of rows) {
    if (r.key === 'librarianName' && typeof r.value === 'string' && r.value.trim()) s.librarianName = r.value;
    if (r.key === 'newCardsPerDay' && (r.value === 10 || r.value === 20 || r.value === 30)) s.newCardsPerDay = r.value;
    if (r.key === 'theme' && (r.value === 'system' || r.value === 'light' || r.value === 'dark')) s.theme = r.value;
  }
  s.aiEnabled = false; // no AI provider keys in this build
  return s;
}

export async function patchSettings(ctx: Ctx, patch: PatchSettingsRequest): Promise<Settings> {
  const entries: [string, unknown][] = [];
  if (patch.librarianName !== undefined) entries.push(['librarianName', patch.librarianName.trim()]);
  if (patch.newCardsPerDay !== undefined) entries.push(['newCardsPerDay', patch.newCardsPerDay]);
  if (patch.theme !== undefined) entries.push(['theme', patch.theme]);
  for (const [key, value] of entries) {
    await ctx.sql`
      insert into settings (key, value, updated_at) values (${key}, ${ctx.sql.json(value as never)}, now())
      on conflict (key) do update set value = excluded.value, updated_at = now()`;
  }
  return getSettings(ctx);
}
