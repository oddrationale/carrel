/**
 * Narration voices through OpenRouter. ElevenLabs and Fish Audio return word timings (read-along follows each phrase);
 * Microsoft MAI-Voice returns none, so it is read one paragraph per request (read-along follows paragraphs).
 * Voice lists come from GET /audio/speech/models and prices from GET /models (both public), cached;
 * the built-in tables below are the fallback.
 */
import { createHash } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { VoiceGroup, VoicePreviewRequest, VoicesResponse } from '@carrel/shared';
import type { Ctx } from '../context.js';
import { badRequest } from '../../lib/http.js';
import { log } from '../../lib/log.js';
import { fetchSpeechModels, fetchSpeechPrices, type SpeechModelInfo } from './openrouter.js';
import { client } from './key.js';
import { assertWithinMonthlyLimit, reconcileLater, recordUsage } from './spending.js';
import { aiEnabled } from '../settings.js';

export type Provider = 'elevenlabs' | 'fish' | 'microsoft';

interface ModelDef {
  model: string;
  name: string;
  default: boolean;
  /** USD per character, from openrouter.ai (2026-12-19) — used only when OpenRouter's price list can't be read */
  fallbackPricePerChar: number;
  /** characters per request */
  maxChars: number;
}

interface ProviderDef {
  provider: Provider;
  label: string;
  sync: 'phrase' | 'paragraph';
  models: ModelDef[];
}

export const PROVIDERS: ProviderDef[] = [
  {
    provider: 'elevenlabs',
    label: 'ElevenLabs · follows each phrase',
    sync: 'phrase',
    models: [
      // Eleven v4 takes up to 10,000 characters, but a timed (JSON) response is capped at 10 MiB of
      // audio (~11 minutes of 128 kbps MP3), so requests stay well under that.
      {
        model: 'elevenlabs/eleven-v4-turbo',
        name: 'Eleven v4 Turbo',
        default: true,
        fallbackPricePerChar: 0.00004,
        maxChars: 4000,
      },
      {
        model: 'elevenlabs/eleven-v4',
        name: 'Eleven v4',
        default: false,
        fallbackPricePerChar: 0.00008,
        maxChars: 4000,
      },
    ],
  },
  {
    provider: 'fish',
    label: 'Fish Audio · follows each phrase',
    sync: 'phrase',
    models: [
      // Timed (JSON) responses carry base64 audio, so requests stay well under OpenRouter's 10 MiB.
      {
        model: 'fish-audio/s3-pro',
        name: 'S3 Pro',
        default: true,
        fallbackPricePerChar: 0.000015,
        maxChars: 3000,
      },
    ],
  },
  {
    provider: 'microsoft',
    label: 'Microsoft · follows each paragraph',
    sync: 'paragraph',
    models: [
      {
        model: 'microsoft/mai-voice-2.1-flash',
        name: 'MAI-Voice 2.1 Flash',
        default: true,
        fallbackPricePerChar: 0.000015,
        maxChars: 3000,
      },
      {
        model: 'microsoft/mai-voice-2.1',
        name: 'MAI-Voice 2.1',
        default: false,
        fallbackPricePerChar: 0.000022,
        maxChars: 3000,
      },
    ],
  },
];

/** ElevenLabs' premade voices offered on OpenRouter, with their accents (ElevenLabs voice library). */
const ELEVEN_VOICES: Record<string, string> = {
  george: 'British',
  sarah: 'American',
  adam: 'American',
  alice: 'British',
  bella: 'American',
  bill: 'American',
  brian: 'American',
  callum: 'Transatlantic',
  charlie: 'Australian',
  chris: 'American',
  daniel: 'British',
  eric: 'American',
  harry: 'American',
  jessica: 'American',
  laura: 'American',
  liam: 'American',
  lily: 'British',
  matilda: 'American',
  river: 'American',
  roger: 'American',
  will: 'American',
};

/**
 * Fish Audio's official English voices (fish.audio, author "Fish Official"). OpenRouter publishes no
 * voice list for Fish, so this table is the list. The id is Fish's reference id.
 */
const FISH_VOICES: { voice: string; name: string; accent: string }[] = [
  {
    voice: 'bf322df2096a46f18c579d0baa36f41d',
    name: 'Adrian',
    accent: 'Deep, measured storyteller',
  },
  { voice: '536d3a5e000945adb7038665781a4aca', name: 'Ethan', accent: 'Clear, calm explainer' },
  { voice: '79d0bd3e4e5444b18f7b6d89b5927bf1', name: 'Jordan', accent: 'Older, confident' },
  { voice: 'e3cd384158934cc9a01029cd7d278634', name: 'Laura', accent: 'Warm, confident narrator' },
  { voice: '933563129e564b19a115bedd57b7406a', name: 'Sarah', accent: 'Soft, gentle' },
  { voice: 'b347db033a6549378b48d00acb0d06cd', name: 'Selene', accent: 'Calm, meditative' },
  { voice: '9a9cf47702da476aa4629e2506d4a857', name: 'Hannah', accent: 'Friendly, professional' },
];

const MS_ENGLISH = [
  'en-US-Ethan',
  'en-US-Grant',
  'en-US-Harper',
  'en-US-Iris',
  'en-US-Jasper',
  'en-US-Olivia',
  'en-US-Sage',
  'en-GB-Emily',
  'en-GB-Harry',
  'en-AU-Isla',
  'en-IN-Dhruv',
  'en-IN-Priya',
];

const LOCALE_ACCENT: Record<string, string> = {
  US: 'American',
  GB: 'British',
  AU: 'Australian',
  IN: 'Indian',
  CA: 'Canadian',
  IE: 'Irish',
  NZ: 'New Zealand',
};

/** "MAI-Voice-2.1-Flash" for microsoft/mai-voice-2.1-flash */
function msSuffix(model: string): string {
  const slug = model.split('/')[1] ?? '';
  return slug.replace(/^mai-voice/, 'MAI-Voice').replace(/-flash$/, '-Flash');
}

const capitalize = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

export interface ResolvedVoice {
  provider: Provider;
  model: string;
  voice: string;
  voiceName: string;
  accent: string;
  pricePerChar: number;
  priceIsEstimate: boolean;
  maxChars: number;
  sync: 'phrase' | 'paragraph';
}

// ---------------------------------------------------------------------------------------------
// Catalog cache
// ---------------------------------------------------------------------------------------------

const TTL_MS = 6 * 3600_000;
let cache: {
  at: number;
  base: string;
  models: Map<string, SpeechModelInfo> | null;
  prices: Map<string, number> | null;
} | null = null;

async function catalog(ctx: Ctx) {
  const base = ctx.config.openrouterBaseUrl;
  if (
    cache &&
    cache.base === base &&
    Date.now() - cache.at < TTL_MS &&
    cache.models &&
    cache.prices
  )
    return cache;
  const [models, prices] = await Promise.all([
    fetchSpeechModels(base).catch((e) => {
      log.warn('could not read OpenRouter speech models; using the built-in voice list', {
        error: String(e),
      });
      return null;
    }),
    fetchSpeechPrices(base).catch((e) => {
      log.warn('could not read OpenRouter prices; using the built-in price table', {
        error: String(e),
      });
      return null;
    }),
  ]);
  // keep a partial result for a minute so a flaky network doesn't hammer OpenRouter
  cache = {
    at: models && prices ? Date.now() : Date.now() - TTL_MS + 60_000,
    base,
    models,
    prices,
  };
  return cache;
}

/** For tests. */
export function clearVoiceCache(): void {
  cache = null;
}

function voicesFor(
  def: ProviderDef,
  m: ModelDef,
  info: SpeechModelInfo | undefined,
): { voice: string; name: string; accent: string }[] {
  if (def.provider === 'fish') return FISH_VOICES;
  if (def.provider === 'elevenlabs') {
    const ids = info?.voices.length ? info.voices : Object.keys(ELEVEN_VOICES);
    // only voices we know are English premades
    return ids
      .filter((v) => v in ELEVEN_VOICES)
      .map((v) => ({ voice: v, name: capitalize(v), accent: ELEVEN_VOICES[v]! }));
  }
  const suffix = msSuffix(m.model);
  const ids = info?.voices.length ? info.voices : MS_ENGLISH.map((v) => `${v}:${suffix}`);
  return ids
    .filter((v) => /^en-[A-Z]{2}-/.test(v))
    .map((v) => {
      const [, region, name] = /^en-([A-Z]{2})-([^:]+)/.exec(v)!;
      return { voice: v, name: name!, accent: LOCALE_ACCENT[region!] ?? region! };
    });
}

export async function listVoices(ctx: Ctx): Promise<VoicesResponse> {
  const c = await catalog(ctx);
  const groups: VoiceGroup[] = PROVIDERS.map((def) => {
    const models = def.models.map((m) => {
      const live = c.prices?.get(m.model);
      return {
        model: m.model,
        name: m.name,
        pricePer1kUsd: (live ?? m.fallbackPricePerChar) * 1000,
        default: m.default,
        estimate: live === undefined,
      };
    });
    const dflt = def.models.find((m) => m.default)!;
    const dm = models.find((m) => m.model === dflt.model)!;
    const g: VoiceGroup = {
      provider: def.provider,
      label: def.label,
      sync: def.sync,
      pricePer1kUsd: Math.round(dm.pricePer1kUsd * 1e6) / 1e6,
      voices: voicesFor(def, dflt, c.models?.get(dflt.model)).map((v) => ({
        id: `${dflt.model}:${v.voice}`,
        model: dflt.model,
        voice: v.voice,
        name: v.name,
        accent: v.accent,
      })),
      models: models.map(({ estimate: _e, ...m }) => ({
        ...m,
        pricePer1kUsd: Math.round(m.pricePer1kUsd * 1e6) / 1e6,
      })),
    };
    if (models.some((m) => m.estimate)) g.priceIsEstimate = true;
    return g;
  });
  return { groups };
}

/** Validate a model + voice (English voices of the supported models only). */
export async function resolveVoice(ctx: Ctx, model: string, voice: string): Promise<ResolvedVoice> {
  const def = PROVIDERS.find((p) => p.models.some((m) => m.model === model));
  const m = def?.models.find((x) => x.model === model);
  if (!def || !m) throw badRequest('That voice model isn’t available.', 'unknown_model');
  const c = await catalog(ctx);
  let v = voice.trim();
  // "model:voice" ids from GET /ai/voices are accepted too
  if (v.startsWith(`${model}:`)) v = v.slice(model.length + 1);
  if (def.provider === 'microsoft') {
    // the same Microsoft voice works with either model: fix the model suffix
    const base = v.split(':')[0]!;
    v = `${base}:${msSuffix(model)}`;
  } else {
    v = v.toLowerCase();
  }
  const known = voicesFor(def, m, c.models?.get(model)).find((x) => x.voice === v);
  if (!known) throw badRequest('That voice isn’t available.', 'unknown_voice');
  const live = c.prices?.get(model);
  return {
    provider: def.provider,
    model,
    voice: v,
    voiceName: known.name,
    accent: known.accent,
    pricePerChar: live ?? m.fallbackPricePerChar,
    priceIsEstimate: live === undefined,
    maxChars: m.maxChars,
    sync: def.sync,
  };
}

export const PREVIEW_TEXT =
  'Alice was beginning to get very tired of sitting by her sister on the bank.';

/** A short spoken sample (MP3). Counts toward the month's spending; repeats are served from a cache. */
export async function previewVoice(ctx: Ctx, req: VoicePreviewRequest): Promise<Buffer> {
  if (!(await aiEnabled(ctx)))
    throw badRequest('Turn on AI features in Settings first.', 'ai_disabled');
  const v = await resolveVoice(ctx, req.model, req.voice);
  const text = (req.text ?? PREVIEW_TEXT).replace(/\s+/g, ' ').trim();
  const key = createHash('sha256')
    .update(`${v.model}\n${v.voice}\n${text}`)
    .digest('hex')
    .slice(0, 32);
  const dir = path.join(ctx.config.workDir, 'previews');
  const file = path.join(dir, `${key}.mp3`);
  const cached = await readFile(file).catch(() => null);
  if (cached?.length) return cached;
  await assertWithinMonthlyLimit(ctx);
  const api = await client(ctx);
  const res = await api.speech({ model: v.model, voice: v.voice, input: text });
  const usageId = await recordUsage(ctx.sql, {
    kind: 'preview',
    model: v.model,
    characters: text.length,
    costUsd: text.length * v.pricePerChar,
    generationId: res.generationId ?? null,
  });
  reconcileLater(ctx.sql, api, usageId, res.generationId);
  await mkdir(dir, { recursive: true });
  await writeFile(`${file}.part`, res.audio);
  await rename(`${file}.part`, file);
  return res.audio;
}
