import type { Settings, PatchSettingsRequest } from '@carrel/shared';
import type { Ctx } from './context.js';
import { checkCanTurnOn, librarianSettings, putSetting } from './librarian/provider.js';
import { DEFAULT_MONTHLY_LIMIT_USD, narrationGone, savedKey } from './ai-leftovers.js';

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
  for (const r of rows) {
    if (r.key === 'librarianName' && typeof r.value === 'string' && r.value.trim())
      s.librarianName = r.value;
    if (r.key === 'newCardsPerDay' && (r.value === 10 || r.value === 20 || r.value === 30))
      s.newCardsPerDay = r.value;
    if (r.key === 'theme' && (r.value === 'system' || r.value === 'light' || r.value === 'dark'))
      s.theme = r.value;
    if (r.key === 'monthlyLimitUsd' && typeof r.value === 'number' && r.value >= 0)
      s.monthlyLimitUsd = r.value;
  }
  // aiEnabled stays false: older apps hide their narration screens.
  const key = await savedKey(ctx);
  s.openrouterKeySet = key.set;
  if (key.hint) s.openrouterKeyHint = key.hint;
  s.librarian = await librarianSettings(ctx);
  return s;
}

export async function patchSettings(ctx: Ctx, patch: PatchSettingsRequest): Promise<Settings> {
  const entries: [string, unknown][] = [];
  if (patch.librarianName !== undefined)
    entries.push(['librarianName', patch.librarianName.trim()]);
  if (patch.newCardsPerDay !== undefined) entries.push(['newCardsPerDay', patch.newCardsPerDay]);
  if (patch.theme !== undefined) entries.push(['theme', patch.theme]);
  if (patch.monthlyLimitUsd !== undefined)
    entries.push(['monthlyLimitUsd', Math.round(patch.monthlyLimitUsd * 100) / 100]);
  if (patch.aiEnabled) throw narrationGone();
  if (patch.librarianModel !== undefined) entries.push(['librarianModel', patch.librarianModel]);
  if (patch.librarianOn !== undefined) {
    if (patch.librarianOn) await checkCanTurnOn(ctx);
    entries.push(['librarianOn', patch.librarianOn]);
  }
  for (const [key, value] of entries) await putSetting(ctx, key, value);
  return getSettings(ctx);
}
