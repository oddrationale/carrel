/**
 * Minimal OpenRouter client for what Carrel uses: key info, text-to-speech and generation stats.
 * Speech: POST /audio/speech. With timestamp_granularities the body is JSON
 * `{ audio (base64), media_type, words: [{ text, start, end }] }` (seconds); without, raw audio bytes.
 * Every response carries `X-Generation-Id`; GET /generation?id= reports `total_cost` a moment later.
 */
import { log } from '../../lib/log.js';
import type { WordTiming } from '../../lib/narration-text.js';

export class OpenRouterError extends Error {
  constructor(
    public status: number,
    message: string,
    public retryable: boolean,
  ) {
    super(message);
  }
}

export interface SpeechRequest {
  model: string;
  voice: string;
  input: string;
  /** ask for word timings (ElevenLabs) */
  words?: boolean;
}

export interface SpeechResult {
  audio: Buffer;
  mediaType: string;
  words?: WordTiming[];
  generationId?: string;
}

export interface KeyInfo {
  label?: string;
  usageUsd?: number;
  limitUsd?: number | null;
}

export interface OpenRouterClient {
  keyInfo(): Promise<KeyInfo>;
  speech(req: SpeechRequest, signal?: AbortSignal): Promise<SpeechResult>;
  /** Reported cost of a finished generation, or null if not available (yet). */
  generationCost(id: string): Promise<number | null>;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function errorMessage(res: Response): Promise<string> {
  const text = await res.text().catch(() => '');
  try {
    const j = JSON.parse(text) as { error?: { message?: string } };
    if (j.error?.message) return j.error.message;
  } catch {
    /* not JSON */
  }
  return text.slice(0, 300) || res.statusText || `HTTP ${res.status}`;
}

export function openRouter(opts: {
  baseUrl: string;
  apiKey: string;
  fetch?: typeof fetch;
}): OpenRouterClient {
  const doFetch = opts.fetch ?? globalThis.fetch;
  const headers = { Authorization: `Bearer ${opts.apiKey}` };

  async function speechOnce(req: SpeechRequest, signal?: AbortSignal): Promise<SpeechResult> {
    const body: Record<string, unknown> = {
      model: req.model,
      voice: req.voice,
      input: req.input,
      response_format: 'mp3',
    };
    if (req.words) body.timestamp_granularities = ['word'];
    const res = await doFetch(`${opts.baseUrl}/audio/speech`, {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: signal ?? AbortSignal.timeout(300_000),
    });
    if (!res.ok) {
      const retryable = res.status === 429 || res.status >= 500;
      throw new OpenRouterError(res.status, await errorMessage(res), retryable);
    }
    const generationId = res.headers.get('x-generation-id') ?? undefined;
    const type = res.headers.get('content-type') ?? '';
    if (type.includes('application/json')) {
      const j = (await res.json()) as {
        audio?: string;
        media_type?: string;
        words?: WordTiming[];
        error?: { message?: string };
      };
      if (!j.audio)
        throw new OpenRouterError(502, j.error?.message ?? 'No audio in the response', true);
      const out: SpeechResult = {
        audio: Buffer.from(j.audio, 'base64'),
        mediaType: j.media_type ?? 'audio/mpeg',
      };
      if (j.words) out.words = j.words;
      if (generationId) out.generationId = generationId;
      return out;
    }
    const audio = Buffer.from(await res.arrayBuffer());
    if (!audio.length) throw new OpenRouterError(502, 'Empty audio', true);
    const out: SpeechResult = { audio, mediaType: type || 'audio/mpeg' };
    if (generationId) out.generationId = generationId;
    return out;
  }

  return {
    async keyInfo() {
      const res = await doFetch(`${opts.baseUrl}/key`, {
        headers,
        signal: AbortSignal.timeout(20_000),
      });
      if (!res.ok)
        throw new OpenRouterError(res.status, await errorMessage(res), res.status >= 500);
      const j = (await res.json()) as {
        data?: { label?: string; usage?: number; limit?: number | null };
      };
      const info: KeyInfo = {};
      if (j.data?.label) info.label = j.data.label;
      if (typeof j.data?.usage === 'number') info.usageUsd = j.data.usage;
      if (j.data && 'limit' in j.data) info.limitUsd = j.data.limit ?? null;
      return info;
    },

    async speech(req, signal) {
      let lastErr: unknown;
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          return await speechOnce(req, signal);
        } catch (e) {
          lastErr = e;
          const retryable =
            e instanceof OpenRouterError ? e.retryable : !(signal?.aborted ?? false);
          if (!retryable || attempt === 2) throw e;
          log.warn('speech request failed, retrying', {
            model: req.model,
            attempt: attempt + 1,
            error: String(e),
          });
          await sleep(2000 * 2 ** attempt);
        }
      }
      throw lastErr;
    },

    async generationCost(id) {
      const res = await doFetch(`${opts.baseUrl}/generation?id=${encodeURIComponent(id)}`, {
        headers,
        signal: AbortSignal.timeout(20_000),
      });
      if (!res.ok) return null;
      const j = (await res.json()) as { data?: { total_cost?: number; usage?: number } };
      const c = j.data?.total_cost ?? j.data?.usage;
      return typeof c === 'number' && Number.isFinite(c) ? c : null;
    },
  };
}

// ---------------------------------------------------------------------------------------------
// Public catalog (no key needed)
// ---------------------------------------------------------------------------------------------

export interface SpeechModelInfo {
  id: string;
  voices: string[];
  timestamps: boolean;
}

/** GET /audio/speech/models → model id → advertised voices. */
export async function fetchSpeechModels(
  baseUrl: string,
  doFetch: typeof fetch = globalThis.fetch,
): Promise<Map<string, SpeechModelInfo>> {
  const res = await doFetch(`${baseUrl}/audio/speech/models`, {
    signal: AbortSignal.timeout(20_000),
  });
  if (!res.ok) throw new Error(`speech models: HTTP ${res.status}`);
  const j = (await res.json()) as {
    data?: {
      id: string;
      output_modalities?: {
        type?: string;
        supported_parameters?: Record<string, { values?: string[] }>;
      }[];
    }[];
  };
  const out = new Map<string, SpeechModelInfo>();
  for (const m of j.data ?? []) {
    const speech = m.output_modalities?.find((o) => o.type === 'speech');
    const params = speech?.supported_parameters ?? {};
    out.set(m.id, {
      id: m.id,
      voices: params.voice?.values ?? [],
      timestamps: (params.timestamp_granularities?.values ?? []).includes('word'),
    });
  }
  return out;
}

/** GET /models?output_modalities=speech → model id → USD per input character. */
export async function fetchSpeechPrices(
  baseUrl: string,
  doFetch: typeof fetch = globalThis.fetch,
): Promise<Map<string, number>> {
  const res = await doFetch(`${baseUrl}/models?output_modalities=speech`, {
    signal: AbortSignal.timeout(20_000),
  });
  if (!res.ok) throw new Error(`models: HTTP ${res.status}`);
  const j = (await res.json()) as { data?: { id: string; pricing?: { prompt?: string } }[] };
  const out = new Map<string, number>();
  for (const m of j.data ?? []) {
    const p = Number(m.pricing?.prompt);
    if (Number.isFinite(p) && p > 0) out.set(m.id, p);
  }
  return out;
}
