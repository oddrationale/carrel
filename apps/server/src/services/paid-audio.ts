/**
 * What Ask Carrel may spend on narration and transcripts.
 *
 * The agent works on a computer at LangSmith that has no key and can be tricked by a book. So the two things that count
 * happen here: the person says yes in Carrel's own chat (`agreedInChat`, from their session, never from the agent), and
 * before each paid request leaves that computer, LangSmith's proxy asks Carrel (`checkRequest`). Carrel works out the
 * most it can cost, takes that off what was agreed, and only then lets the key go along.
 * https://docs.langchain.com/langsmith/sandbox-auth-proxy.md#callback-credential-example
 *
 * Whatever isn't exactly as expected is refused, and the request never leaves. Nothing of a request or the key is kept
 * or logged. Carrel sends nothing to the service itself.
 */
import { createHmac, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import type { AppCtx, PersonCtx } from './context.js';
import { mp3Seconds } from '../lib/mp3.js';
import { errorKind, log } from '../lib/log.js';

export type AudioWork = 'narrate' | 'transcribe';
/** The most that one yes can be for, in US dollars */
export const MOST_USD = 50;
const VALID = '3 days';

// ---------------------------------------------------------------- the yes

/** The row that a yes in the chat fills in. Until then it allows nothing. */
export async function askedFor(
  ctx: PersonCtx,
  tokenId: string,
  a: { edition: string; work: AudioWork; usd: number; mark: string },
): Promise<void> {
  await ctx.sql`
    delete from audio_allowances where token_id = ${tokenId}::uuid
      and coalesce(opened_at, created_at) < now() - ${VALID}::interval`;
  await ctx.sql`
    insert into audio_allowances (token_id, edition_id, work, mark, agreed)
    values (${tokenId}::uuid, ${a.edition}::uuid, ${a.work}, ${a.mark}, ${Math.round(a.usd * 1e6)})
    on conflict (mark) do nothing`;
}

/** The person said yes to these questions, in this chat (sendToChat in own-agent.ts). */
export async function agreedInChat(ctx: PersonCtx, chat: string, marks: string[]): Promise<void> {
  if (marks.length)
    await ctx.sql`
      update audio_allowances a set chat_id = ${chat}::uuid from access_tokens t
      where t.id = a.token_id and t.user_id = ${ctx.viewer.userId}::uuid and t.own_agent
        and a.mark = any(${marks}::text[]) and a.opened_at is null`;
}

/** From now on it may be spent. Works once for a yes, and not without one. */
export async function openAllowance(ctx: PersonCtx, tokenId: string, mark: string) {
  const opened = await ctx.sql`
    update audio_allowances set opened_at = now()
    where token_id = ${tokenId}::uuid and mark = ${mark} and chat_id is not null and opened_at is null
    returning id`;
  return opened.length > 0;
}

/** The last one that was opened, so that the same question is a new one afterwards. */
export async function lastAllowance(ctx: PersonCtx, tokenId: string): Promise<string | null> {
  const [last] = await ctx.sql<{ id: string }[]>`
    select id from audio_allowances where token_id = ${tokenId}::uuid and opened_at is not null
    order by opened_at desc limit 1`;
  return last?.id ?? null;
}

/**
 * Takes this off what was agreed for the chat, or answers false and takes nothing. Only the last yes for this kind of
 * work counts: what is left of the one before isn't for another book. (The `check` on the table holds the limit too.)
 */
async function spend(app: AppCtx, chat: string, work: AudioWork, cost: number): Promise<boolean> {
  const taken = await app.sql`
    update audio_allowances set spent = spent + ${cost}
    where spent + ${cost} <= agreed and id = (
      select a.id from audio_allowances a join access_tokens t on t.id = a.token_id
      join users u on u.id = t.user_id
      where u.role = 'owner' and a.chat_id = ${chat}::uuid and a.work = ${work} and t.own_agent and t.scope = 'write'
        and a.opened_at > now() - ${VALID}::interval
      order by a.opened_at desc limit 1)
    returning id`;
  return taken.length > 0;
}

/** Whether this chat has a yes that still counts, for what is free */
async function hasAllowance(app: AppCtx, chat: string): Promise<boolean> {
  const found = await app.sql`
    select 1 from audio_allowances a join access_tokens t on t.id = a.token_id
    join users u on u.id = t.user_id
    where u.role = 'owner' and a.chat_id = ${chat}::uuid and t.own_agent and t.scope = 'write'
      and a.opened_at > now() - ${VALID}::interval limit 1`;
  return found.length > 0;
}

/**
 * How far the paid work in a chat is, in percent, each time that it got further. It goes by the money: what is agreed
 * to is the estimate and a tenth more (mcp/paid-audio.ts).
 */
export function audioProgress(ctx: PersonCtx, chat: string) {
  let before: string | undefined;
  return async (): Promise<{ audio: { work: AudioWork; percent: number } } | undefined> => {
    const [a] = await ctx.sql<{ id: string; work: AudioWork; agreed: number; spent: number }[]>`
      select a.id, a.work, a.agreed::float8 as agreed, a.spent::float8 as spent
      from audio_allowances a join access_tokens t on t.id = a.token_id
      where a.chat_id = ${chat}::uuid and t.user_id = ${ctx.viewer.userId}::uuid and a.opened_at is not null
      order by a.opened_at desc limit 1`;
    const now = a ? `${a.id} ${a.spent}` : '';
    const further = before !== undefined && now !== before && !!a?.spent;
    before = now;
    if (!further) return;
    const percent = Math.min(99, Math.round((a!.spent / a!.agreed) * 110));
    return { audio: { work: a!.work, percent } };
  };
}

// ---------------------------------------------------------------- each request

const AT = 'https://openrouter.ai/api/v1';

/**
 * The one voice service and the one for transcripts, with what they charge in millionths of a dollar. Checked with real
 * requests in December 2026. When they get dearer, more than was agreed can be spent, by as much as the price went up.
 */
const NARRATION = { model: 'fish-audio/s3-pro', perByte: 15 } as const;
const TRANSCRIPT = { model: 'elevenlabs/scribe-v3', perHour: 200_000 } as const;
/** Key terms cost a quarter more, of 20 seconds or more. (That least is only for over 100 terms, but it's next to nothing.) */
const KEYTERMS = { more: 0.25, leastSeconds: 20 } as const;
/** Of the files that the skill's script sends. A file that claims to be shorter than its size says counts by its size. */
const BYTES_PER_SECOND = 32_000 / 8;

const Narration = z.strictObject({
  model: z.literal(NARRATION.model),
  voice: z.string().regex(/^[0-9a-f]{32}$/),
  input: z.string().min(1).max(10_000),
  response_format: z.literal('mp3'),
  timestamp_granularities: z.tuple([z.literal('word')]).optional(),
  speed: z.number().min(0.5).max(2).optional(),
});
const Transcript = z.strictObject({
  model: z.literal(TRANSCRIPT.model),
  input_audio: z.strictObject({ data: z.string().min(1), format: z.literal('mp3') }),
  response_format: z.literal('verbose_json'),
  timestamp_granularities: z.array(z.enum(['word', 'segment'])).max(2),
  language: z
    .string()
    .regex(/^[a-z]{2,3}$/)
    .optional(),
  keyterms: z.array(z.string().max(200)).max(1000).optional(),
  provider: z
    .strictObject({
      options: z.strictObject({
        elevenlabs: z.strictObject({ tag_audio_events: z.literal(false) }),
      }),
    })
    .optional(),
});

/** What the proxy says about a request. `headers` are lists, by names as they were sent. */
const Asked = z.object({
  host: z.literal('openrouter.ai'),
  port: z.literal(443),
  request: z.object({
    method: z.string(),
    url: z.string(),
    headers: z.record(z.string(), z.array(z.string())),
    body_base64: z.string().default(''),
    body_truncated: z.boolean().default(false),
  }),
});

class Refused extends Error {}
const must = (ok: unknown, why: string) => {
  if (!ok) throw new Refused(why);
};

/** Others could change what a request does, or what it costs. */
const HEADERS = new Set(
  'accept accept-encoding authorization connection content-length content-type host user-agent'.split(
    ' ',
  ),
);

/** The body, if it says just one thing: a name that comes twice, say, is read in one way here and in another there. */
function readOnce(base64: string): unknown {
  const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(
    Buffer.from(base64, 'base64'),
  );
  const body: unknown = JSON.parse(text);
  must(JSON.stringify(body) === text, 'odd_json');
  return body;
}

function narrationCost(body: unknown): number {
  const { input } = Narration.parse(body);
  return Buffer.byteLength(input) * NARRATION.perByte;
}

function transcriptCost(body: unknown): number {
  const { input_audio, keyterms } = Transcript.parse(body);
  const audio = Buffer.from(input_audio.data, 'base64');
  must(audio.toString('base64') === input_audio.data, 'odd_audio');
  const plays = mp3Seconds(audio);
  must(plays, 'odd_audio');
  const seconds = Math.max(plays!, audio.length / BYTES_PER_SECOND);
  const more = keyterms ? Math.max(seconds, KEYTERMS.leastSeconds) * KEYTERMS.more : 0;
  return Math.ceil(((seconds + more) / 3600) * TRANSCRIPT.perHour);
}

async function check(app: AppCtx, chat: string, text: string): Promise<void> {
  const { request } = Asked.parse(JSON.parse(text));
  const names = Object.entries(request.headers).map(([k, v]) => [k.toLowerCase(), v] as const);
  const headers = new Map(names);
  must(
    headers.size === names.length && names.every(([k, v]) => HEADERS.has(k) && v.length === 1),
    'odd_headers',
  );
  must(headers.get('host')?.[0] === 'openrouter.ai', 'odd_host');
  if (request.method === 'GET') {
    // What one piece really cost
    must(/^\/generation\?id=[\w-]{1,100}$/.test(request.url.replace(AT, '')), 'odd_address');
    must(await hasAllowance(app, chat), 'no_allowance');
    return;
  }
  must(request.method === 'POST' && !request.body_truncated, 'odd_request');
  must(headers.get('content-type')?.[0] === 'application/json', 'odd_headers');
  const work: AudioWork | undefined = (
    { [`${AT}/audio/speech`]: 'narrate', [`${AT}/audio/transcriptions`]: 'transcribe' } as const
  )[request.url];
  must(work, 'odd_address');
  const body = readOnce(request.body_base64);
  const cost = work === 'narrate' ? narrationCost(body) : transcriptCost(body);
  must(await spend(app, chat, work!, cost), 'no_allowance');
}

/** What the agent (apps/agent/sandbox) sends with a chat's id, to show that it comes from there. */
export const proofFor = (secret: string, chat: string): string =>
  createHmac('sha256', secret).update(`audio ${chat}`).digest('hex');

export interface Asker {
  chat: string | undefined;
  proof: string | undefined;
  key: string | undefined;
}

/** Whether the proxy itself asks, for a chat of ours. Before anything else is read. */
export function isOurProxy(app: AppCtx, { chat, proof, key }: Asker): boolean {
  const secret = app.config.agent?.secret;
  if (!secret || !proof || !key || !chat || !/^[0-9a-f-]{36}$/.test(chat)) return false;
  const [a, b] = [Buffer.from(proof), Buffer.from(proofFor(secret, chat))];
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Whether this request may go out. Taken off first: an answer that gets lost costs a part of what was agreed, no more. */
export async function checkRequest(app: AppCtx, chat: string, text: string): Promise<boolean> {
  try {
    await check(app, chat, text);
    return true;
  } catch (e) {
    // (Never the error's own words: they can quote the book.)
    const why = e instanceof Refused ? e.message : errorKind(e);
    log.warn('refused paid audio for Ask Carrel', { why });
    return false;
  }
}
