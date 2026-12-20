import type { Settings, PatchSettingsRequest } from '@carrel/shared';
import type { Ctx } from './context.js';
import { badRequest } from '../lib/http.js';
import { keyStatus } from './ai/key.js';
import { DEFAULT_MONTHLY_LIMIT_USD } from './ai/spending.js';

export const DEFAULT_SETTINGS: Settings = {
  librarianName: 'Carrel',
  aiEnabled: false,
  newCardsPerDay: 20,
  theme: 'system',
  monthlyLimitUsd: DEFAULT_MONTHLY_LIMIT_USD,
  openrouterKeySet: false,
};

export async function getSettings(ctx: Ctx): Promise<Settings> {
  const rows = await ctx.sql<{ key: string; value: unknown }[]>`select key, value from settings`;
  const s: Settings = { ...DEFAULT_SETTINGS };
  let aiWanted = false;
  for (const r of rows) {
    if (r.key === 'librarianName' && typeof r.value === 'string' && r.value.trim())
      s.librarianName = r.value;
    if (r.key === 'newCardsPerDay' && (r.value === 10 || r.value === 20 || r.value === 30))
      s.newCardsPerDay = r.value;
    if (r.key === 'theme' && (r.value === 'system' || r.value === 'light' || r.value === 'dark'))
      s.theme = r.value;
    if (r.key === 'aiEnabled') aiWanted = r.value === true;
    if (r.key === 'monthlyLimitUsd' && typeof r.value === 'number' && r.value >= 0)
      s.monthlyLimitUsd = r.value;
  }
  const key = await keyStatus(ctx);
  s.openrouterKeySet = key.set;
  if (key.hint) s.openrouterKeyHint = key.hint;
  if (key.fromEnv) s.openrouterKeyFromEnv = true;
  // AI features need a key; without one the switch reads off whatever was saved.
  s.aiEnabled = aiWanted && key.set;
  return s;
}

export async function aiEnabled(ctx: Ctx): Promise<boolean> {
  return (await getSettings(ctx)).aiEnabled;
}

export async function patchSettings(ctx: Ctx, patch: PatchSettingsRequest): Promise<Settings> {
  const entries: [string, unknown][] = [];
  if (patch.librarianName !== undefined)
    entries.push(['librarianName', patch.librarianName.trim()]);
  if (patch.newCardsPerDay !== undefined) entries.push(['newCardsPerDay', patch.newCardsPerDay]);
  if (patch.theme !== undefined) entries.push(['theme', patch.theme]);
  if (patch.monthlyLimitUsd !== undefined)
    entries.push(['monthlyLimitUsd', Math.round(patch.monthlyLimitUsd * 100) / 100]);
  if (patch.aiEnabled !== undefined) {
    if (patch.aiEnabled && !(await keyStatus(ctx)).set) {
      throw badRequest('Add an OpenRouter key first.', 'no_key');
    }
    entries.push(['aiEnabled', patch.aiEnabled]);
  }
  for (const [key, value] of entries) {
    await ctx.sql`
      insert into settings (key, value, updated_at) values (${key}, ${ctx.sql.json(value as never)}, now())
      on conflict (key) do update set value = excluded.value, updated_at = now()`;
  }
  return getSettings(ctx);
}
