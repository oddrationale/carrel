import { createRoute, z } from '@hono/zod-openapi';
import { streamSSE } from 'hono/streaming';
import {
  ApiErrorBody,
  Chat,
  ChatDetail,
  ChatsQuery,
  ChatsResponse,
  Citation,
  CitationQuery,
  CreateChatRequest,
  LibrarianMemory,
  LibrarianModelsResponse,
  LibrarianSettings,
  OkResponse,
  PatchChatRequest,
  PutLibrarianKeyRequest,
  RunChatRequest,
} from '@carrel/shared';
import type { Context } from 'hono';
import type { Ctx } from '../services/context.js';
import { bodyOf, errors, IdParam, json, newRouter, type AppEnv } from './common.js';
import { HttpError } from '../lib/http.js';
import { log } from '../lib/log.js';
import { furthestInBook } from '../services/books.js';
import { AgentUnreachable, clearMemory, getMemory } from '../services/librarian/agent-service.js';
import {
  chatDetail,
  chatRow,
  createChat,
  deleteChat,
  ERROR_TEXT,
  listChats,
  renameChat,
} from '../services/librarian/chats.js';
import { resolveCitation } from '../services/librarian/citations.js';
import {
  deleteKey,
  librarianSettings,
  listModels,
  saveKey,
} from '../services/librarian/provider.js';
import { LibrarianRuns } from '../services/librarian/runs.js';

const ok = { ok: true as const };
const PING_MS = 15_000;
const busy = json(ApiErrorBody, 'A reply is being written in this chat');
const down = json(ApiErrorBody, 'The librarian’s service or OpenRouter can’t be reached');
const events = {
  description:
    'Server-sent events: `metadata`, `values` (the conversation so far), `messages` (more text), `custom` (steps), `values` again at the end, `error`.',
  content: { 'text/event-stream': { schema: z.string() } },
};

const reach = async <T>(work: Promise<T>): Promise<T> => {
  try {
    return await work;
  } catch (e) {
    if (e instanceof AgentUnreachable)
      throw new HttpError(503, 'librarian_unavailable', ERROR_TEXT.unavailable!);
    throw e;
  }
};

/** The built-in librarian: its settings, chats and the replies being written. */
export function librarianRoutes(ctx: Ctx) {
  const r = newRouter();
  const runs = new LibrarianRuns(ctx, (id) => furthestInBook(ctx, id));
  ctx.librarian = runs;

  const follow = (c: Context<AppEnv>, chatId: string) => {
    c.header('Cache-Control', 'no-cache, no-transform');
    c.header('X-Accel-Buffering', 'no');
    return streamSSE(c, async (stream) => {
      const gone = new AbortController();
      stream.onAbort(() => gone.abort());
      const ping = setInterval(() => void stream.write(': ping\n\n').catch(() => {}), PING_MS);
      try {
        for await (const e of runs.follow(c.get('user'), chatId, gone.signal))
          await stream.writeSSE({ event: e.event, data: JSON.stringify(e.data) });
      } catch (e) {
        if (gone.signal.aborted) return;
        log.warn('could not follow a reply', { chat: chatId, error: String(e) });
        await stream.writeSSE({
          event: 'error',
          data: JSON.stringify({ error: 'failed', message: ERROR_TEXT.failed }),
        });
      } finally {
        clearInterval(ping);
      }
    });
  };

  r.openapi(
    createRoute({
      method: 'put',
      path: '/librarian/key',
      tags: ['librarian'],
      description:
        'Save the owner’s OpenRouter key, after checking it with OpenRouter. It is stored encrypted and never returned.',
      request: bodyOf(PutLibrarianKeyRequest),
      responses: { 200: json(LibrarianSettings), 502: down, ...errors },
    }),
    async (c) => {
      await saveKey(ctx, c.req.valid('json').key);
      return c.json(await librarianSettings(ctx), 200);
    },
  );
  r.openapi(
    createRoute({
      method: 'delete',
      path: '/librarian/key',
      tags: ['librarian'],
      description: 'Remove the saved key. This also turns the librarian off.',
      responses: { 200: json(LibrarianSettings), ...errors },
    }),
    async (c) => {
      await deleteKey(ctx);
      return c.json(await librarianSettings(ctx), 200);
    },
  );
  r.openapi(
    createRoute({
      method: 'get',
      path: '/librarian/models',
      tags: ['librarian'],
      description: 'Models the librarian can use, with their prices, the suggested ones first.',
      responses: { 200: json(LibrarianModelsResponse), 502: down, ...errors },
    }),
    async (c) => c.json({ items: await listModels(ctx) }, 200),
  );
  r.openapi(
    createRoute({
      method: 'get',
      path: '/librarian/memory',
      tags: ['librarian'],
      description: 'What the librarian keeps about the user between chats.',
      responses: { 200: json(LibrarianMemory), 503: down, ...errors },
    }),
    async (c) => c.json({ text: await reach(getMemory(ctx, c.get('user').id)) }, 200),
  );
  r.openapi(
    createRoute({
      method: 'delete',
      path: '/librarian/memory',
      tags: ['librarian'],
      responses: { 200: json(OkResponse), 503: down, ...errors },
    }),
    async (c) => {
      await reach(clearMemory(ctx, c.get('user').id));
      return c.json(ok, 200);
    },
  );
  r.openapi(
    createRoute({
      method: 'get',
      path: '/librarian/citations/{code}',
      tags: ['librarian'],
      description: 'Where a citation (a `cite:` link in an answer) points.',
      request: { params: z.object({ code: z.string().max(40) }), query: CitationQuery },
      responses: { 200: json(Citation), ...errors },
    }),
    async (c) => {
      const q = c.req.valid('query').quote;
      const quotes = Array.isArray(q) ? q : q ? [q] : [];
      return c.json(await resolveCitation(ctx, c.req.valid('param').code, quotes), 200);
    },
  );

  r.openapi(
    createRoute({
      method: 'get',
      path: '/chats',
      tags: ['librarian'],
      description: 'Chats with the librarian, the latest first.',
      request: { query: ChatsQuery },
      responses: { 200: json(ChatsResponse), ...errors },
    }),
    async (c) =>
      c.json({ items: await listChats(ctx, c.get('user').id, c.req.valid('query')) }, 200),
  );
  r.openapi(
    createRoute({
      method: 'post',
      path: '/chats',
      tags: ['librarian'],
      description:
        'Start a chat, about one book or the whole library. It is listed once it has a message.',
      request: bodyOf(CreateChatRequest),
      responses: { 201: json(ChatDetail, 'Made'), ...errors },
    }),
    async (c) => c.json(await createChat(ctx, c.get('user').id, c.req.valid('json').bookId), 201),
  );
  r.openapi(
    createRoute({
      method: 'get',
      path: '/chats/{id}',
      tags: ['librarian'],
      request: { params: IdParam },
      responses: { 200: json(ChatDetail), ...errors },
    }),
    async (c) => c.json(await chatDetail(ctx, c.get('user').id, c.req.valid('param').id), 200),
  );
  r.openapi(
    createRoute({
      method: 'patch',
      path: '/chats/{id}',
      tags: ['librarian'],
      request: { params: IdParam, ...bodyOf(PatchChatRequest) },
      responses: { 200: json(Chat), ...errors },
    }),
    async (c) =>
      c.json(
        await renameChat(ctx, c.get('user').id, c.req.valid('param').id, c.req.valid('json').title),
        200,
      ),
  );
  r.openapi(
    createRoute({
      method: 'delete',
      path: '/chats/{id}',
      tags: ['librarian'],
      request: { params: IdParam },
      responses: { 200: json(OkResponse), ...errors },
    }),
    async (c) => {
      const { id } = c.req.valid('param');
      await chatRow(ctx, c.get('user').id, id);
      runs.stop(id);
      await deleteChat(ctx, c.get('user').id, id);
      return c.json(ok, 200);
    },
  );
  r.openapi(
    createRoute({
      method: 'post',
      path: '/chats/{id}/runs',
      tags: ['librarian'],
      description:
        'Send a message, answer an approval card, or try the last message again, and follow the reply. ' +
        'The reply goes on when the connection closes; pick it up again with GET /chats/{id}/stream.',
      request: { params: IdParam, ...bodyOf(RunChatRequest) },
      responses: { 200: events, 409: busy, ...errors },
    }),
    async (c) => {
      const { id } = c.req.valid('param');
      await runs.start(c.get('user'), id, c.req.valid('json'));
      return follow(c, id) as never;
    },
  );
  r.openapi(
    createRoute({
      method: 'get',
      path: '/chats/{id}/stream',
      tags: ['librarian'],
      description:
        'Follow the reply being written; answers with the conversation when there is none.',
      request: { params: IdParam },
      responses: { 200: events, ...errors },
    }),
    async (c) => {
      const { id } = c.req.valid('param');
      await chatRow(ctx, c.get('user').id, id);
      return follow(c, id) as never;
    },
  );
  r.openapi(
    createRoute({
      method: 'post',
      path: '/chats/{id}/stop',
      tags: ['librarian'],
      description: 'Stop the reply being written. What is there stays.',
      request: { params: IdParam },
      responses: { 200: json(OkResponse), ...errors },
    }),
    async (c) => {
      const { id } = c.req.valid('param');
      await chatRow(ctx, c.get('user').id, id);
      runs.stop(id);
      return c.json(ok, 200);
    },
  );

  return r;
}
