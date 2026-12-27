/**
 * Carrel's own agent (apps/agent), which runs at LangSmith: whether it is on for someone, and their chats with it.
 *
 * - On: the person gets an access token for it, Read only or with Full access, which LangSmith keeps as that person's
 *   own secret. Carrel has only its hash, as of every token. Turning it off, revoking it in Connections and removing the person all end
 *   it at once, whatever LangSmith does.
 * - Whose a chat is, is said here, with every request and from the session (`ctx`). LangSmith keeps people apart by it.
 *   The secret that goes along shows that Carrel asks. LangSmith may repeat it in what it answers, so nothing of an
 *   answer goes on to an app but what own-agent-answers.ts picks.
 * - A chat that works with files has a computer of its own there (apps/agent/sandbox), which is deleted with the chat.
 */
import type {
  Chat,
  ChatRun,
  ChatState,
  OwnAgent,
  SendToChatRequest,
  SetOwnAgentRequest,
  TokenScope,
} from '@carrel/shared';
import type { AgentConfig } from '../config.js';
import type { AppCtx, PersonCtx, SystemCtx } from './context.js';
import { seenEvents, seenRuns, seenState } from './own-agent-answers.js';
import { agreedInChat, audioProgress } from './paid-audio.js';
import { createAccessToken, newAccessToken } from './tokens.js';
import { conflict, forbidden, HttpError, notFound } from '../lib/http.js';
import { errorKind, log } from '../lib/log.js';

/** What the agent is called there (agent.ts), and where it looks for a person's token (tools/mcp.ts). */
const AGENT = 'carrel';
const PATIENCE_MS = 20_000;
const UUID = '[0-9a-f-]{36}';
const DAY_MS = 24 * 60 * 60 * 1000;

function agentOf(app: AppCtx): AgentConfig {
  if (!app.config.agent) throw notFound('Ask Carrel isn’t set up on this server.');
  return app.config.agent;
}

const unavailable = () =>
  new HttpError(502, 'agent_unavailable', 'Ask Carrel isn’t available. Try again later.');

const chatChanged = () => conflict('This chat has changed. Open it again.', 'chat_changed');

interface Request {
  method: string;
  headers: Record<string, string>;
  body?: unknown;
  /** Whoever waits for it is gone */
  gone?: AbortSignal;
}

/** One request to LangSmith. (What it sends back can hold secrets, so the log gets only the status.) */
async function request(url: string, { method, headers, body, gone }: Request): Promise<Response> {
  const what = `${method} ${new URL(url).pathname.replace(/[0-9a-f-]{36}/g, '…')}`;
  // (Only until it answers: an answer of the agent may take minutes.)
  const patience = new AbortController();
  const timer = setTimeout(() => patience.abort(), PATIENCE_MS);
  let res: Response;
  try {
    res = await fetch(url, {
      method,
      headers: { 'content-type': 'application/json', ...headers },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      redirect: 'error',
      signal: gone ? AbortSignal.any([gone, patience.signal]) : patience.signal,
    });
  } catch (e) {
    if (!gone?.aborted) log.warn('Ask Carrel could not be reached', { what, error: errorKind(e) });
    throw unavailable();
  } finally {
    clearTimeout(timer);
  }
  if (res.ok) return res;
  await res.body?.cancel();
  const chat = what.includes('/threads');
  if (res.status === 404 && (chat || what.includes('/sandboxes')))
    throw notFound('Chat not found.');
  log.warn('Ask Carrel refused a request', { what, status: res.status });
  // (409: somebody has a chat with this id. 422: the question isn't open any more.)
  if (chat && (res.status === 409 || res.status === 422)) throw chatChanged();
  throw unavailable();
}

// ---------------------------------------------------------------------------- on and off

/** Their token for the agent, if it's on. */
async function tokenRow(ctx: PersonCtx) {
  const [t] = await ctx.sql<{ scope: TokenScope }[]>`
    select scope from access_tokens where user_id = ${ctx.viewer.userId}::uuid and own_agent`;
  return t;
}

async function mayAsk(ctx: PersonCtx) {
  if (ctx.viewer.role === 'owner') return true;
  if (!ctx.config.agent?.members) return false;
  const [row] = await ctx.sql`select 1 from users where id = ${ctx.viewer.userId}::uuid
    and removed_at is null and ask_carrel_allowed`;
  return !!row;
}

export async function checkMayAsk(ctx: PersonCtx) {
  if (!(await mayAsk(ctx))) throw forbidden();
}

export async function getOwnAgent(ctx: PersonCtx): Promise<OwnAgent> {
  const available = !!ctx.config.agent && (await mayAsk(ctx));
  const t = available && (await tokenRow(ctx));
  return { available, on: !!t, ...(t ? { scope: t.scope } : {}) };
}

/** One request to LangSmith's own API, with this server's key. */
async function langsmith<T>(app: AppCtx, method: string, path: string, body?: unknown): Promise<T> {
  const { api, key, workspace } = agentOf(app);
  const headers = { 'x-api-key': key, 'x-tenant-id': workspace };
  const res = await request(api + path, { method, headers, body });
  return (method === 'DELETE' ? undefined : await res.json()) as T;
}

/** LangSmith's own list of people and their secrets. */
async function secretsOf(ctx: PersonCtx) {
  const { workspace } = agentOf(ctx);
  const call = <T>(method: string, path: string, body?: unknown) =>
    langsmith<T>(ctx, method, `/v1/agent-auth/${path}`, body);
  const { principal } = await call<{ principal: { id: string } }>('POST', 'principals', {
    provider: 'trusted_backend',
    issuer: workspace,
    subject: ctx.viewer.userId,
  });
  const owner = { owner_type: 'user', owner_id: principal.id };
  return {
    keep: (value: string) =>
      call('POST', 'connections', {
        slug: AGENT,
        display_name: 'Carrel',
        credential: { kind: 'secret', ...owner, value },
      }),
    forget: async () => {
      const mine = new URLSearchParams({ ...owner, slug: AGENT });
      const { items } = await call<{ items: { credential_id: string; owner_id: string }[] }>(
        'GET',
        `credentials?${mine.toString()}`,
      );
      for (const c of items)
        if (c.owner_id === principal.id) await call('DELETE', `credentials/${c.credential_id}`);
    },
  };
}

const revoke = (ctx: PersonCtx) => ctx.sql`
  delete from access_tokens where user_id = ${ctx.viewer.userId}::uuid and own_agent`;

/** Changes of one person run one after the other, or LangSmith could end up with another token than the last one. */
const turns = new Map<string, Promise<void>>();
function inTurn(ctx: PersonCtx, change: () => Promise<void>): Promise<void> {
  const before = turns.get(ctx.viewer.userId) ?? Promise.resolve();
  const mine = before.catch(() => {}).then(change);
  turns.set(ctx.viewer.userId, mine);
  return mine;
}

export async function setOwnAgent(
  ctx: PersonCtx,
  { on, scope = 'read' }: SetOwnAgentRequest,
): Promise<OwnAgent> {
  await checkMayAsk(ctx);
  agentOf(ctx);
  // (At once, also when an earlier change still waits for LangSmith.)
  await revoke(ctx);
  await inTurn(ctx, async () => {
    await revoke(ctx);
    const token = newAccessToken();
    // Before LangSmith gets it: then whatever revokes it meanwhile is the last word, and nothing brings it back.
    if (on) await createAccessToken(ctx, { name: 'Ask Carrel', scope }, { token, ownAgent: true });
    try {
      const secrets = await secretsOf(ctx);
      await secrets.forget();
      if (on) await secrets.keep(token);
    } catch (e) {
      // (What LangSmith still has opens nothing any more, so it's off either way.)
      if (!on) return;
      await revoke(ctx);
      throw e;
    }
  });
  return getOwnAgent(ctx);
}

// ---------------------------------------------------------------------------- chats

interface More {
  body?: unknown;
  gone?: AbortSignal;
  last?: string | undefined;
}
/** One request to the agent itself, for this person. */
const ask = (ctx: PersonCtx, method: string, path: string, more?: More) =>
  askFor(ctx, ctx.viewer.userId, method, path, more);

function askFor(app: AppCtx, userId: string, method: string, path: string, more: More = {}) {
  const { url, secret } = agentOf(app);
  const { last, ...rest } = more;
  const headers = {
    'x-mda-ingress-secret': secret,
    'x-mda-user-id': userId,
    ...(last ? { 'last-event-id': last } : {}),
  };
  return request(url + path, { method, headers, ...rest });
}

export async function listChats(ctx: PersonCtx): Promise<Chat[]> {
  const body = {
    limit: 100,
    sort_by: 'updated_at',
    sort_order: 'desc',
    select: ['thread_id', 'updated_at', 'status', 'metadata'],
  };
  const res = await ask(ctx, 'POST', '/threads/search', { body });
  const threads = (await res.json()) as {
    thread_id: string;
    updated_at: string;
    status: string;
    metadata?: { title?: unknown };
  }[];
  return threads.map((t) => ({
    id: t.thread_id,
    title: typeof t.metadata?.title === 'string' ? t.metadata.title : '',
    updatedAt: new Date(t.updated_at).toISOString(),
    busy: t.status === 'busy',
  }));
}

export async function chatState(ctx: PersonCtx, id: string): Promise<ChatState> {
  return seenState(await (await ask(ctx, 'GET', `/threads/${id}/state`)).json());
}

export async function chatRuns(
  ctx: PersonCtx,
  id: string,
  status: 'running' | 'pending',
): Promise<ChatRun[]> {
  return seenRuns(await (await ask(ctx, 'GET', `/threads/${id}/runs?status=${status}`)).json());
}

interface Messages {
  messages?: { type: string; tool_calls?: { id: string; name: string }[]; tool_call_id?: string }[];
}
interface Waiting {
  values?: Messages;
  tasks: {
    interrupts?: { id: string; value?: { requests?: Record<string, { message: string }> } }[];
    /** When it's done, and the others of the same step aren't. Then its questions are over. */
    result?: Messages | null;
  }[];
}

/**
 * Ends the calls that wait for an answer, and none of them is made: after a No, or a message instead of an answer. A No
 * can't go to the agent as an answer. Its MCP client would first send the call once more without it, and if Carrel had
 * nothing to ask any more by then, it would make the change. What had a Yes before is done, and its result stays.
 */
async function leaveWaiting(ctx: PersonCtx, id: string, no: string[] = []): Promise<void> {
  const state = (await (await ask(ctx, 'GET', `/threads/${id}/state`)).json()) as Waiting;
  const questions = state.tasks.flatMap((t) => (t.result ? [] : (t.interrupts ?? [])));
  const refused = questions.filter((q) => no.includes(q.id));
  if (refused.length < no.length) throw chatChanged();
  const messages = state.values?.messages ?? [];
  const results = state.tasks.flatMap((t) => t.result?.messages ?? []);
  const done = [...messages, ...results].map((m) => m.tool_call_id);
  const calls = messages.findLast((m) => m.type === 'ai')?.tool_calls ?? [];
  const waiting = calls.filter((c) => !done.includes(c.id));
  if (!questions.length || !waiting.length) return;
  const words = refused.flatMap((q) =>
    Object.values(q.value?.requests ?? {}).map((r) => r.message),
  );
  const content = (tool: string) =>
    [
      'This was not done.',
      // (An agent that this one gave a part of the work to.)
      tool === 'task' && 'Earlier steps of this task may have been done.',
      words.length
        ? `Carrel asked the user this, and they said no:\n\n${words.join('\n\n')}\n\n`
        : 'Carrel asked the user, and they wrote the next message instead of an answer.',
      waiting.length > 1 &&
        'No other call that waited was made either. If one of them is something else that the user still wants, make that call again.',
    ]
      .filter(Boolean)
      .join(' ')
      .trim();
  await ask(ctx, 'POST', `/threads/${id}/state`, {
    body: {
      values: {
        // (With an id: when two tabs say No at once, there is still one result for each call.)
        messages: waiting.map(({ id, name }) => ({
          type: 'tool',
          id: `no-${id}`,
          name,
          tool_call_id: id,
          content: content(name),
        })),
      },
      as_node: 'tools',
    },
  });
}

/** How an answer comes: whole messages after each step, and the words as they are written. */
const STREAM_MODES = ['values', 'updates', 'messages-tuple'];

export interface ChatStream {
  body: ReadableStream<Uint8Array>;
  run?: string;
}

// One allowance across tabs and devices, including requests still waiting for headers.
const streams = new Map<string, number>();

async function chatStream(
  ctx: PersonCtx,
  id: string,
  open: () => Promise<Response>,
  joined?: string,
): Promise<ChatStream> {
  const { userId } = ctx.viewer;
  const count = streams.get(userId) ?? 0;
  if (count >= 4) throw new HttpError(429, 'chat_stream_limit', 'Close another chat first.');
  streams.set(userId, count + 1);
  const release = () => {
    const left = streams.get(userId)! - 1;
    if (left) streams.set(userId, left);
    else streams.delete(userId);
  };
  try {
    const res = await open();
    const run =
      joined ?? new RegExp(`/runs/(${UUID})$`).exec(res.headers.get('content-location') ?? '')?.[1];
    return {
      body: seenEvents(res.body!, run, release, audioProgress(ctx, id)),
      ...(run ? { run } : {}),
    };
  } catch (e) {
    release();
    throw e;
  }
}

/** Sends a message, or a Yes or No to a question. The agent goes on when the app closes, and `joinChat` finds it again. */
export async function sendToChat(
  ctx: PersonCtx,
  id: string,
  { input, command }: SendToChatRequest,
  gone: AbortSignal,
): Promise<ChatStream> {
  return chatStream(ctx, id, async () => {
    agentOf(ctx);
    if (!(await tokenRow(ctx)))
      throw conflict('Turn on Ask Carrel in Settings first.', 'agent_off');
    const message = input?.messages[0];
    const no = Object.entries(command?.resume ?? {})
      .filter(([, { responses }]) => Object.values(responses).some((r) => r.action === 'decline'))
      .map(([question]) => question);
    if (message) {
      const title = message.content.replace(/\s+/g, ' ').slice(0, 80);
      const body = { thread_id: id, if_exists: 'do_nothing', metadata: { title } };
      const made = await ask(ctx, 'POST', '/threads', { body });
      const { status } = (await made.json()) as { status?: string };
      if (status === 'interrupted') await leaveWaiting(ctx, id);
    } else if (no.length) await leaveWaiting(ctx, id, no);
    else {
      const keys = Object.values(command!.resume).flatMap((q) => Object.keys(q.responses));
      const marks = keys.map((k) => k.replace(/^agree_/, ''));
      await agreedInChat(ctx, id, marks);
    }
    return ask(ctx, 'POST', `/threads/${id}/runs/stream`, {
      body: {
        assistant_id: AGENT,
        ...(message
          ? { input: { messages: [{ type: 'human', ...message }] } }
          : no.length
            ? { input: null }
            : { command: { resume: yesTo(command!.resume) }, strict_resume: true }),
        stream_mode: STREAM_MODES,
        stream_resumable: true,
        on_disconnect: 'continue',
      },
      gone,
    });
  });
}

/** As MCP has it: a yes comes with what was filled in, and Carrel's questions have nothing to fill in. */
const yesTo = (resume: NonNullable<SendToChatRequest['command']>['resume']) =>
  mapValues(resume, ({ responses }) => ({
    responses: mapValues(responses, () => ({ action: 'accept', content: {} })),
  }));
const mapValues = <A, B>(from: Record<string, A>, to: (a: A) => B): Record<string, B> =>
  Object.fromEntries(Object.entries(from).map(([k, v]) => [k, to(v)]));

/** An answer that is being written, from the event after `last` (-1: from its start), or from now on. */
export async function joinChat(
  ctx: PersonCtx,
  { id, run, last }: { id: string; run: string; last?: string | undefined },
  gone: AbortSignal,
): Promise<ChatStream> {
  return chatStream(
    ctx,
    id,
    async () => {
      const path = `/threads/${id}/runs/${run}`;
      // A run can finish between losing the connection and coming back for its last words.
      const detail = await ask(ctx, 'GET', path, { gone });
      const answer = (await detail.json()) as { thread_id: string; run_id: string };
      if (answer.thread_id !== id || answer.run_id !== run) throw notFound('Chat not found.');
      const modes = new URLSearchParams(STREAM_MODES.map((m) => ['stream_mode', m]));
      return ask(ctx, 'GET', `${path}/stream?${modes.toString()}`, { gone, last });
    },
    run,
  );
}

/** Ends what is being written, and what waits. LangSmith forgets the words of a cut answer, so they are put back. */
export async function stopChat(ctx: PersonCtx, id: string, text = ''): Promise<void> {
  let cut = false;
  // (What waits first, or it would start.)
  for (const status of ['pending', 'running'] as const)
    for (const { run_id } of await chatRuns(ctx, id, status))
      try {
        await ask(ctx, 'POST', `/threads/${id}/runs/${run_id}/cancel?wait=1&action=interrupt`);
        cut = status === 'running';
      } catch (e) {
        // (Just finished: then its words are there.)
        if (!(e instanceof HttpError && [404, 409].includes(e.status))) throw e;
      }
  if (cut && text.trim())
    await ask(ctx, 'POST', `/threads/${id}/state`, {
      body: { values: { messages: [{ type: 'ai', content: text }] }, as_node: 'model_request' },
    });
}

export async function deleteChat(ctx: PersonCtx, id: string): Promise<void> {
  await stopChat(ctx, id);
  const chat = (await (await ask(ctx, 'GET', `/threads/${id}`)).json()) as WithComputer;
  // (Before the chat: when this fails, they can try again.)
  for (const name of computersOf(chat)) await deleteComputer(ctx, name);
  await ask(ctx, 'DELETE', `/threads/${id}`);
}

// ---------------------------------------------------------------------------- their computers

/** Where LangSmith writes down which computers a chat has, by their names. */
interface WithComputer {
  metadata?: { ls_mda_sandbox_binding?: { sandboxes?: Record<string, unknown> } };
}
const COMPUTERS = '/v2/sandboxes/boxes';
/** Those of this agent. The workspace may have others, and the key could delete them too. */
const isOurs = (name: string) => name.startsWith(`${AGENT}--`);
const computersOf = ({ metadata }: WithComputer): string[] =>
  Object.keys(metadata?.ls_mda_sandbox_binding?.sandboxes ?? {}).filter(isOurs);

const deleteComputer = (app: AppCtx, name: string) =>
  langsmith(app, 'DELETE', `${COMPUTERS}/${encodeURIComponent(name)}`).catch((e) => {
    // (Gone already.)
    if (!(e instanceof HttpError && e.status === 404)) throw e;
  });

/**
 * Deletes the computers that no chat has any more, such as when one was made while its chat was being deleted. Only
 * those of this server, as the agent wrote on them (apps/agent/sandbox): another one may use the same agent. Any request
 * that fails ends it: a chat that isn't known would lose its files.
 */
export async function deleteLostComputers(ctx: SystemCtx): Promise<void> {
  if (!ctx.config.agent) return;
  const label = `carrel-server=${new URL(ctx.config.publicUrl).host}`;
  const boxes: { name: string; created_at: string; labels?: Record<string, string> }[] = [];
  for (let more = true; more;) {
    const page = new URLSearchParams({ label, limit: '100', offset: `${boxes.length}` });
    const path = `${COMPUTERS}?${page.toString()}`;
    const { sandboxes } = await langsmith<{ sandboxes: typeof boxes }>(ctx, 'GET', path);
    boxes.push(...sandboxes);
    more = sandboxes.length === 100;
  }
  const people = await ctx.sql<{ id: string }[]>`select id from users`;
  let deleted = 0;
  for (const { name, created_at, labels } of boxes) {
    const chat = labels?.['carrel-chat'];
    if (!chat || !isOurs(name) || Date.parse(created_at) > Date.now() - DAY_MS) continue;
    let used = false;
    for (const { id } of people) {
      if (used) break;
      const body = { ids: [chat], limit: 1, select: ['thread_id'] };
      const res = await askFor(ctx, id, 'POST', '/threads/search', { body });
      used = ((await res.json()) as { thread_id: string }[]).some((t) => t.thread_id === chat);
    }
    if (used) continue;
    await deleteComputer(ctx, name);
    deleted++;
  }
  log.info('looked for computers without a chat', { lookedAt: boxes.length, deleted });
}
