/**
 * Replies being written. Carrel's server starts a run in the agent service and keeps reading it to
 * the end, whether or not an app is still listening; it saves the reply as it grows and passes it on
 * to whoever follows. Closing the app never loses an answer, and only Stop stops one.
 */
import { randomUUID } from 'node:crypto';
import {
  chatTitleFrom,
  toStreamMessage,
  type ChatApproval,
  type ChatStep,
  type ChatStreamEvent,
  type RunChatRequest,
} from '@carrel/shared';
import type { RunRequest } from '@carrel/agent/protocol';
import type { Ctx } from '../context.js';
import type { AuthUser } from '../../api/common.js';
import { badRequest, conflict } from '../../lib/http.js';
import { log } from '../../lib/log.js';
import { AgentUnreachable, runAgent } from './agent-service.js';
import { chatMessages, chatRow, type ChatRow } from './chats.js';
import { librarianSettings, providerKey } from './provider.js';
import { startRunToken } from './run-tokens.js';
import { spoilerProtection } from './spoilers.js';

const MAX_RUN_MS = 15 * 60_000;
const SAVE_EVERY_MS = 3000;

interface Live {
  runId: string;
  chatId: string;
  messageId: string;
  text: string;
  steps: ChatStep[];
  stop: AbortController;
  listeners: Set<(e: ChatStreamEvent | null) => void>;
}

const authorsText = async (ctx: Ctx, bookId: string) =>
  (
    await ctx.sql<{ name: string }[]>`
      select a.name from book_authors ba join authors a on a.id = ba.author_id
      where ba.book_id = ${bookId}::uuid order by ba.position`
  )
    .map((a) => a.name)
    .join(', ') || 'an unknown author';

export class LibrarianRuns {
  private live = new Map<string, Live>();
  /** Chats between "start" and the first row, so two taps don't start two replies. */
  private starting = new Set<string>();

  constructor(
    private ctx: Ctx,
    /** The furthest place in a book, 0..1 */
    private furthest: (bookId: string) => Promise<number>,
  ) {}

  /** After a restart: replies that were being written stay as far as they got. */
  async recover(): Promise<void> {
    await this.ctx.sql`
      update chat_messages set status = 'stopped',
        steps = (select coalesce(jsonb_agg(case when s->>'status' = 'running' then jsonb_set(s, '{status}', '"failed"') else s end order by i), '[]'::jsonb)
                 from jsonb_array_elements(steps) with ordinality as t(s, i))
      where status = 'running'`;
  }

  running = (chatId: string) => this.live.has(chatId);

  /** Start a reply. It runs on by itself; follow it with `follow`. */
  async start(user: AuthUser, chatId: string, req: RunChatRequest): Promise<void> {
    const { ctx } = this;
    const chat = await chatRow(ctx, user.id, chatId);
    const settings = await librarianSettings(ctx);
    if (!settings.on)
      throw badRequest('The librarian is turned off. Turn it on in Settings.', 'librarian_off');
    if (this.live.has(chatId) || this.starting.has(chatId))
      throw conflict('The librarian is still answering in this chat.', 'busy');
    this.starting.add(chatId);
    try {
      const { live, input } = await this.begin(chat, req, settings.model);
      this.live.set(chatId, live);
      void this.run(user, chat, live, input, settings.model);
    } finally {
      this.starting.delete(chatId);
    }
  }

  /** Save the message and an empty reply (or pick up the reply that waited for a yes). */
  private async begin(
    chat: ChatRow,
    req: RunChatRequest,
    model: string,
  ): Promise<{ live: Live; input: Pick<RunRequest, 'input' | 'resume'> }> {
    const { sql } = this.ctx;
    const make = (messageId: string, text = '', steps: ChatStep[] = []): Live => ({
      runId: randomUUID(),
      chatId: chat.id,
      messageId,
      text,
      steps,
      stop: new AbortController(),
      listeners: new Set(),
    });
    if ('approval' in req) {
      const waiting = chat.approval;
      if (!waiting || waiting.id !== req.approval.id)
        throw conflict('That question was already answered.', 'approval_gone');
      if (req.approval.approve.length !== waiting.actions.length)
        throw badRequest('Answer yes or no to each change.');
      const [m] = await sql<{ id: string; text: string; steps: ChatStep[] }[]>`
        select id, text, steps from chat_messages where chat_id = ${chat.id}::uuid and role = 'librarian'
        order by seq desc limit 1`;
      if (!m) throw conflict('That question was already answered.', 'approval_gone');
      await sql.begin(async (tx) => {
        await tx`update chats set approval = null, last_activity_at = now() where id = ${chat.id}::uuid`;
        await tx`update chat_messages set status = 'running' where id = ${m.id}::uuid`;
      });
      return { live: make(m.id, m.text, m.steps), input: { resume: req.approval } };
    }

    let text: string;
    if ('retry' in req) {
      const [last] = await sql<{ text: string; seq: number }[]>`
        select text, seq from chat_messages where chat_id = ${chat.id}::uuid and role = 'user' order by seq desc limit 1`;
      if (!last) throw badRequest('There’s nothing to try again.');
      text = last.text;
      await sql`delete from chat_messages where chat_id = ${chat.id}::uuid and seq > ${last.seq}`;
    } else {
      text = req.message;
      await sql`insert into chat_messages (chat_id, role, text) values (${chat.id}::uuid, 'user', ${text})`;
    }
    const [m] = await sql<{ id: string }[]>`
      insert into chat_messages (chat_id, role, status, model)
      values (${chat.id}::uuid, 'librarian', 'running', ${model}) returning id`;
    await sql`
      update chats set approval = null, last_activity_at = now(),
        title = case when title = '' then ${chatTitleFrom(text)} else title end
      where id = ${chat.id}::uuid`;
    return { live: make(m!.id), input: { input: text } };
  }

  private tell(live: Live, e: ChatStreamEvent) {
    for (const l of live.listeners) l(e);
  }

  private async save(live: Live) {
    await this.ctx.sql`
      update chat_messages set text = ${live.text}, steps = ${this.ctx.sql.json(live.steps as never)}
      where id = ${live.messageId}::uuid`;
  }

  private async request(
    user: AuthUser,
    chat: ChatRow,
    input: Pick<RunRequest, 'input' | 'resume'>,
    model: string,
    token: string,
    name: string,
  ): Promise<RunRequest> {
    const { ctx } = this;
    const apiKey = await providerKey(ctx);
    if (!apiKey) throw new Error('no key');
    let book: RunRequest['context']['book'];
    let hideSpoilers = true;
    if (chat.book_id) {
      const at = await this.furthest(chat.book_id);
      const place =
        at <= 0
          ? 'They haven’t started it.'
          : at >= 0.98
            ? 'They have finished it.'
            : `Their furthest place is ${Math.round(at * 100)}%.`;
      book = {
        id: chat.book_id,
        title: chat.book_title ?? '',
        authors: await authorsText(ctx, chat.book_id),
        place,
      };
      hideSpoilers =
        at < 0.98 && (await spoilerProtection(ctx, [chat.book_id])).get(chat.book_id) !== false;
    }
    return {
      threadId: chat.id,
      ...input,
      model,
      provider: { baseUrl: ctx.config.openrouterBaseUrl!, apiKey },
      carrel: { mcpUrl: `${ctx.config.internalUrl}/mcp`, token },
      context: {
        userId: user.id,
        librarianName: name,
        today: new Date().toLocaleDateString('en-GB', {
          timeZone: ctx.config.timezone,
          weekday: 'long',
          day: 'numeric',
          month: 'long',
          year: 'numeric',
        }),
        ...(book ? { book } : {}),
        hideSpoilers,
      },
    };
  }

  private async run(
    user: AuthUser,
    chat: ChatRow,
    live: Live,
    input: Pick<RunRequest, 'input' | 'resume'>,
    model: string,
  ): Promise<void> {
    const { ctx } = this;
    let status: 'done' | 'stopped' | 'failed' = 'done';
    let errorCode: string | null = null;
    let approval: ChatApproval | null = null;
    let cost = 0;
    let tokens = 0;
    let finished = false;
    let tooLong = false;
    let dirty = false;
    const fail = (code: string, why: string) => {
      status = 'failed';
      errorCode = code;
      log.warn('the librarian could not answer', { chat: chat.id, code, why: why.slice(0, 300) });
    };
    const cap = setTimeout(() => {
      tooLong = true;
      live.stop.abort();
    }, MAX_RUN_MS);
    const saver = setInterval(() => {
      if (!dirty) return;
      dirty = false;
      void this.save(live).catch(() => {});
    }, SAVE_EVERY_MS);

    const [named] = await ctx.sql<{ value: unknown }[]>`
      select value from settings where key = 'librarianName'`.catch(() => []);
    const name = typeof named?.value === 'string' && named.value.trim() ? named.value : 'Carrel';
    const token = startRunToken(
      {
        tokenId: live.runId,
        tokenName: name,
        scope: 'write',
        lastClient: null,
        user,
        librarian: { model },
      },
      MAX_RUN_MS + 60_000,
    );
    // Text before and after a tool call are separate paragraphs, also after a yes.
    let part = live.text ? 'before' : '';
    try {
      const req = await this.request(user, chat, input, model, token.token, name);
      for await (const e of runAgent(ctx, req, live.stop.signal)) {
        if (e.type === 'text') {
          const delta = part && part !== e.id ? `\n\n${e.delta.trimStart()}` : e.delta;
          if (part && part !== e.id && !e.delta.trim()) continue;
          part = e.id;
          live.text += delta;
          dirty = true;
          this.tell(live, {
            event: 'messages',
            data: [{ type: 'AIMessageChunk', id: live.messageId, content: delta }, {}],
          });
        } else if (e.type === 'step') {
          const { type: _, ...step } = e;
          const at = live.steps.findIndex((s) => s.id === step.id);
          live.steps =
            at < 0 ? [...live.steps, step] : live.steps.map((s, i) => (i === at ? step : s));
          dirty = true;
          this.tell(live, {
            event: 'custom',
            data: { type: 'steps', messageId: live.messageId, steps: live.steps },
          });
        } else if (e.type === 'approval') approval = { id: e.id, actions: e.actions };
        else if (e.type === 'usage') {
          cost += e.costUsd ?? 0;
          tokens += e.inputTokens + e.outputTokens;
        } else if (e.type === 'error') fail(e.code, e.message);
        else if (e.type === 'done') {
          finished = true;
          if (e.reason === 'stopped') status = 'stopped';
        }
      }
      if (!finished && !live.stop.signal.aborted) fail('failed', 'the agent service stopped early');
    } catch (e) {
      if (!live.stop.signal.aborted)
        fail(e instanceof AgentUnreachable ? 'unavailable' : 'failed', String(e));
    } finally {
      token.end();
      clearTimeout(cap);
      clearInterval(saver);
    }
    if (tooLong) fail('too_long', 'over the time limit');
    else if (live.stop.signal.aborted) status = 'stopped';
    // A step without an end was cut off; one that waits for a yes is still to come.
    live.steps = live.steps
      .filter((s) => !(approval && s.status === 'running'))
      .map((s) => (s.status === 'running' ? { ...s, status: 'failed' as const } : s));
    // An answer without a word isn't one.
    if (status === 'done' && !approval && !live.text.trim()) fail('model_error', 'an empty answer');

    try {
      await ctx.sql.begin(async (tx) => {
        await tx`
          update chat_messages set text = ${live.text}, steps = ${ctx.sql.json(live.steps as never)}, status = ${status},
            error_code = ${errorCode}, model = ${model}, cost_usd = coalesce(cost_usd, 0) + ${cost}
          where id = ${live.messageId}::uuid`;
        await tx`
          update chats set approval = ${approval ? ctx.sql.json(approval as never) : null}, last_activity_at = now()
          where id = ${chat.id}::uuid`;
        if (tokens || cost)
          await tx`
            insert into ai_usage (kind, model, cost_usd, cost_source) values ('chat', ${model}, ${cost}, 'reported')`;
      });
    } catch (e) {
      log.error('could not save a reply', { chat: chat.id, error: String(e) });
    }
    this.live.delete(chat.id);
    const end = await this.snapshot(chat.id, approval).catch(() => null);
    if (end) this.tell(live, end);
    for (const l of live.listeners) l(null);
  }

  private async snapshot(chatId: string, approval: ChatApproval | null): Promise<ChatStreamEvent> {
    return {
      event: 'values',
      data: {
        messages: (await chatMessages(this.ctx, chatId)).map(toStreamMessage),
        ...(approval ? { __interrupt__: [{ id: approval.id, value: approval }] } : {}),
      },
    };
  }

  /** The conversation so far, then the reply as it is written. Ends when the reply does. */
  async *follow(
    user: AuthUser,
    chatId: string,
    signal: AbortSignal,
  ): AsyncGenerator<ChatStreamEvent> {
    const chat = await chatRow(this.ctx, user.id, chatId);
    const live = this.live.get(chatId);
    if (!live) {
      yield await this.snapshot(chatId, chat.approval);
      return;
    }
    const queue: (ChatStreamEvent | null)[] = [];
    let wake = () => {};
    const listen = (e: ChatStreamEvent | null) => {
      queue.push(e);
      wake();
    };
    const stop = () => wake();
    signal.addEventListener('abort', stop);
    try {
      yield { event: 'metadata', data: { run_id: live.runId } };
      const messages = await chatMessages(this.ctx, chatId);
      if (this.live.get(chatId) !== live) {
        const now = await chatRow(this.ctx, user.id, chatId);
        yield await this.snapshot(chatId, now.approval);
        return;
      }
      // From here to the snapshot nothing waits, so no piece is missed or sent twice.
      live.listeners.add(listen);
      yield {
        event: 'values',
        data: {
          messages: messages.map((m) =>
            toStreamMessage(
              m.id === live.messageId ? { ...m, text: live.text, steps: live.steps } : m,
            ),
          ),
        },
      };
      while (!signal.aborted) {
        while (queue.length) {
          const e = queue.shift()!;
          if (e === null) return;
          yield e;
        }
        await new Promise<void>((resolve) => {
          wake = resolve;
          if (signal.aborted) resolve();
        });
      }
    } finally {
      signal.removeEventListener('abort', stop);
      live.listeners.delete(listen);
    }
  }

  stop(chatId: string): void {
    this.live.get(chatId)?.stop.abort();
  }

  /** Before the server goes down: save what there is. */
  async close(): Promise<void> {
    const all = [...this.live.values()];
    for (const l of all) l.stop.abort();
    for (let i = 0; i < 20 && this.live.size; i++) await new Promise((r) => setTimeout(r, 100));
  }
}
