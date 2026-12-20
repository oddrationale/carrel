/**
 * The OpenRouter key: OPENROUTER_API_KEY wins when set; otherwise the key saved in Settings,
 * stored encrypted (AES-256-GCM, key from SESSION_SECRET via HKDF). The key is never returned by the API.
 */
import type { AiKeyTestResponse } from '@carrel/shared';
import type { Ctx } from '../context.js';
import { badRequest } from '../../lib/http.js';
import { isSealed, open, seal, type SealedSecret } from '../../lib/secret-box.js';
import { log } from '../../lib/log.js';
import { openRouter, OpenRouterError, type OpenRouterClient } from './openrouter.js';

const SETTING = 'openrouterKey';
const PURPOSE = 'openrouter-api-key';

interface StoredKey {
  box: SealedSecret;
  hint: string;
}

export const maskKey = (k: string) => (k.length > 12 ? `${k.slice(0, 6)}…${k.slice(-4)}` : '…');

async function readStored(ctx: Ctx): Promise<StoredKey | null> {
  const [row] = await ctx.sql<
    { value: StoredKey }[]
  >`select value from settings where key = ${SETTING}`;
  const v = row?.value;
  return v && isSealed(v.box) ? v : null;
}

export async function getApiKey(ctx: Ctx): Promise<string | null> {
  if (ctx.config.openrouterApiKey) return ctx.config.openrouterApiKey;
  const stored = await readStored(ctx);
  if (!stored) return null;
  const key = open(ctx.config.sessionSecret, PURPOSE, stored.box);
  if (!key)
    log.warn(
      'the saved OpenRouter key can’t be decrypted (SESSION_SECRET changed?); save it again',
    );
  return key;
}

export async function keyStatus(
  ctx: Ctx,
): Promise<{ set: boolean; hint?: string; fromEnv: boolean }> {
  if (ctx.config.openrouterApiKey)
    return { set: true, hint: maskKey(ctx.config.openrouterApiKey), fromEnv: true };
  const stored = await readStored(ctx);
  if (!stored || !open(ctx.config.sessionSecret, PURPOSE, stored.box))
    return { set: false, fromEnv: false };
  return { set: true, hint: stored.hint, fromEnv: false };
}

export async function saveKey(ctx: Ctx, key: string): Promise<void> {
  const k = key.trim();
  if (/\s/.test(k)) throw badRequest('That doesn’t look like an OpenRouter key.', 'invalid_key');
  const value: StoredKey = { box: seal(ctx.config.sessionSecret, PURPOSE, k), hint: maskKey(k) };
  await ctx.sql`
    insert into settings (key, value, updated_at) values (${SETTING}, ${ctx.sql.json(value as never)}, now())
    on conflict (key) do update set value = excluded.value, updated_at = now()`;
}

/** Remove the saved key. AI features turn off unless OPENROUTER_API_KEY still provides one. */
export async function deleteKey(ctx: Ctx): Promise<void> {
  await ctx.sql`delete from settings where key = ${SETTING}`;
  if (!ctx.config.openrouterApiKey) {
    await ctx.sql`
      insert into settings (key, value, updated_at) values ('aiEnabled', 'false'::jsonb, now())
      on conflict (key) do update set value = excluded.value, updated_at = now()`;
  }
}

/** An OpenRouter client with the current key, or a 400 `no_key`. */
export async function client(ctx: Ctx): Promise<OpenRouterClient> {
  const apiKey = await getApiKey(ctx);
  if (!apiKey) throw badRequest('Add an OpenRouter key in Settings first.', 'no_key');
  return openRouter({ baseUrl: ctx.config.openrouterBaseUrl, apiKey });
}

/** Calls OpenRouter's GET /key (free). */
export async function testKey(ctx: Ctx): Promise<AiKeyTestResponse> {
  const apiKey = await getApiKey(ctx);
  if (!apiKey) return { ok: false, message: 'No key saved.' };
  try {
    const info = await openRouter({ baseUrl: ctx.config.openrouterBaseUrl, apiKey }).keyInfo();
    const out: AiKeyTestResponse = { ok: true };
    if (info.label) out.label = info.label;
    return out;
  } catch (e) {
    if (e instanceof OpenRouterError && (e.status === 401 || e.status === 403))
      return { ok: false, message: 'OpenRouter didn’t accept this key.' };
    return { ok: false, message: 'Couldn’t reach OpenRouter. Try again in a moment.' };
  }
}
