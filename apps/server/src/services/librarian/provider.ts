/**
 * The librarian's model provider: OpenRouter, with the owner's own key. The key comes from
 * OPENROUTER_API_KEY, or is saved in Settings, encrypted (AES-256-GCM, key from SESSION_SECRET). The
 * API never gives it back.
 */
import type { LibrarianModel, LibrarianSettings } from '@carrel/shared';
import type { Ctx } from '../context.js';
import { badRequest, HttpError } from '../../lib/http.js';
import { log } from '../../lib/log.js';
import { isSealed, open, seal, type SealedSecret } from '../../lib/secret-box.js';

/** Not `openrouterKey`: that one is left over from narration, and older apps offer to remove it. */
const KEY_SETTING = 'librarianKey';
const PURPOSE = 'librarian-openrouter-key';

export const DEFAULT_MODEL = 'anthropic/claude-sonnet-5.6';
const SUGGESTED: Record<string, string> = {
  [DEFAULT_MODEL]: 'A good balance for most questions',
  'anthropic/claude-haiku-5.5': 'Quick and cheap',
  'anthropic/claude-opus-5.6': 'The most careful, and slower',
};

interface StoredKey {
  box: SealedSecret;
  hint: string;
}

export const maskKey = (k: string) => (k.length > 12 ? `${k.slice(0, 6)}…${k.slice(-4)}` : '…');

const setting = async (ctx: Ctx, key: string): Promise<unknown> =>
  (await ctx.sql<{ value: unknown }[]>`select value from settings where key = ${key}`)[0]?.value;

export async function putSetting(ctx: Ctx, key: string, value: unknown): Promise<void> {
  await ctx.sql`
    insert into settings (key, value, updated_at) values (${key}, ${ctx.sql.json(value as never)}, now())
    on conflict (key) do update set value = excluded.value, updated_at = now()`;
}

async function savedKey(ctx: Ctx): Promise<{ key: string; hint: string } | null> {
  const v = (await setting(ctx, KEY_SETTING)) as StoredKey | undefined;
  if (!v || !isSealed(v.box)) return null;
  const key = open(ctx.config.sessionSecret, PURPOSE, v.box);
  if (!key) {
    log.warn('the saved OpenRouter key can’t be read (SESSION_SECRET changed?); save it again');
    return null;
  }
  return { key, hint: v.hint };
}

export async function providerKey(ctx: Ctx): Promise<string | null> {
  return ctx.config.openrouterApiKey ?? (await savedKey(ctx))?.key ?? null;
}

export async function librarianSettings(ctx: Ctx): Promise<LibrarianSettings> {
  // Left out: a key saved earlier stays saved but isn't mentioned, because the apps ask for the list of
  // models when there is one.
  if (!ctx.config.librarian)
    return { available: false, on: false, keySet: false, model: DEFAULT_MODEL, monthUsd: 0 };
  const env = ctx.config.openrouterApiKey;
  const saved = env ? null : await savedKey(ctx);
  const hint = env ? maskKey(env) : saved?.hint;
  const model = await setting(ctx, 'librarianModel');
  const [month] = await ctx.sql<{ n: number }[]>`
    select coalesce(sum(cost_usd), 0)::float8 as n from ai_usage
    where kind = 'chat' and at >= date_trunc('month', now())`;
  const keySet = !!hint;
  return {
    available: !!ctx.config.agentUrl,
    on: !!ctx.config.agentUrl && keySet && (await setting(ctx, 'librarianOn')) === true,
    keySet,
    ...(hint ? { keyHint: hint } : {}),
    ...(env ? { keyFromEnv: true } : {}),
    model: typeof model === 'string' && model ? model : DEFAULT_MODEL,
    monthUsd: Math.round((month?.n ?? 0) * 1e6) / 1e6,
  };
}

/** Turning it on needs a key. */
export async function checkCanTurnOn(ctx: Ctx): Promise<void> {
  if (!ctx.config.agentUrl)
    throw badRequest('This server doesn’t run the librarian’s service.', 'librarian_unavailable');
  if (!(await providerKey(ctx))) throw badRequest('Add an OpenRouter key first.', 'no_key');
}

/** Check a key with OpenRouter (a free call), then save it. */
export async function saveKey(ctx: Ctx, key: string): Promise<void> {
  if (ctx.config.openrouterApiKey)
    throw badRequest('The key is set on the server (OPENROUTER_API_KEY).', 'key_from_env');
  const k = key.trim();
  if (!/^[\x21-\x7e]+$/.test(k))
    throw badRequest('That doesn’t look like an OpenRouter key.', 'invalid_key');
  let status: number;
  try {
    const res = await fetch(`${ctx.config.openrouterBaseUrl}/key`, {
      headers: { authorization: `Bearer ${k}` },
      signal: AbortSignal.timeout(15_000),
    });
    status = res.status;
    await res.body?.cancel();
  } catch {
    throw new HttpError(502, 'provider_unreachable', 'Couldn’t reach OpenRouter. Try again.');
  }
  if (status === 401 || status === 403)
    throw badRequest('OpenRouter didn’t accept this key.', 'invalid_key');
  if (status >= 400)
    throw new HttpError(502, 'provider_unreachable', 'OpenRouter had a problem. Try again.');
  const value: StoredKey = { box: seal(ctx.config.sessionSecret, PURPOSE, k), hint: maskKey(k) };
  await putSetting(ctx, KEY_SETTING, value);
}

/** Remove the saved key. The librarian turns off with it. */
export async function deleteKey(ctx: Ctx): Promise<void> {
  await ctx.sql`delete from settings where key in (${KEY_SETTING}, 'librarianOn')`;
}

// ---------------------------------------------------------------------------- models

interface ListedModel {
  id?: unknown;
  name?: unknown;
  context_length?: unknown;
  pricing?: { prompt?: unknown; completion?: unknown };
  supported_parameters?: unknown;
  architecture?: { output_modalities?: unknown };
}

/** Room for the tools, a chapter or two and the conversation. */
const MIN_CONTEXT = 60_000;
const MODELS_TTL_MS = 60 * 60 * 1000;
const cached = new Map<string, { at: number; items: LibrarianModel[] }>();

/** Models that can use tools, the suggested ones first. */
export async function listModels(ctx: Ctx): Promise<LibrarianModel[]> {
  const base = ctx.config.openrouterBaseUrl!;
  const have = cached.get(base);
  if (have && Date.now() - have.at < MODELS_TTL_MS) return have.items;
  let data: ListedModel[];
  try {
    const res = await fetch(`${base}/models`, { signal: AbortSignal.timeout(20_000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    data = ((await res.json()) as { data?: ListedModel[] }).data ?? [];
  } catch (e) {
    if (have) return have.items;
    log.warn('could not list models', { error: String(e) });
    throw new HttpError(
      502,
      'provider_unreachable',
      'Couldn’t load the list of models. Try again.',
    );
  }
  const perMillion = (v: unknown) => Math.round(Number(v) * 1e6 * 1e4) / 1e4;
  const list = (v: unknown) => (Array.isArray(v) ? (v as unknown[]) : []);
  const items = data.flatMap((m): LibrarianModel[] => {
    const input = perMillion(m.pricing?.prompt);
    const output = perMillion(m.pricing?.completion);
    if (typeof m.id !== 'string' || !(input >= 0) || !(output >= 0)) return [];
    // `:batch` prices are for answers that come hours later.
    if (m.id.endsWith(':batch') || !list(m.supported_parameters).includes('tools')) return [];
    const out = list(m.architecture?.output_modalities);
    if (out.length && (out.length > 1 || out[0] !== 'text')) return [];
    if (Number(m.context_length) < MIN_CONTEXT) return [];
    const suggested = SUGGESTED[m.id];
    return [
      {
        id: m.id,
        name: typeof m.name === 'string' ? m.name : m.id,
        inputPerMillion: input,
        outputPerMillion: output,
        ...(suggested ? { suggested } : {}),
      },
    ];
  });
  const order = Object.keys(SUGGESTED);
  const rank = (m: LibrarianModel) => (m.suggested ? order.indexOf(m.id) : order.length);
  items.sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));
  cached.set(base, { at: Date.now(), items });
  return items;
}
