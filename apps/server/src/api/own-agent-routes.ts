/**
 * Ask Carrel, the chat with Carrel's own agent (services/own-agent.ts). For people with access, signed in: never with
 * an access token, so the agent can't talk to itself. Who asks comes from the session only.
 *
 * The chats have LangGraph's paths, so that the apps can use its client (`useStream`). But this isn't a way through to
 * the agent's server: every request there is made up anew from the ids, a message or an answer.
 */
import { z } from '@hono/zod-openapi';
import {
  ApiErrorBody,
  ChatRun,
  ChatsResponse,
  ChatState,
  OkResponse,
  OwnAgent,
  SendToChatRequest,
  SetOwnAgentRequest,
  StopChatRequest,
} from '@carrel/shared';
import type { Context } from 'hono';
import { bodyOf, ctxOf, errors, IdParam, json, newRouter, whileSignedIn } from './common.js';
import { IN_APP, rawGet, route } from './needs.js';
import { okAfter, thin } from './thin.js';
import { notFound } from '../lib/http.js';
import * as agent from '../services/own-agent.js';

const refused = {
  ...errors,
  403: json(ApiErrorBody, 'Ask Carrel is unavailable to this person'),
  409: json(ApiErrorBody, 'Ask Carrel is off (`agent_off`), or the chat has changed'),
  502: json(ApiErrorBody, 'LangSmith can’t be reached or refuses (`agent_unavailable`)'),
};
const stream = {
  description: 'The answer as it is written, as server-sent events',
  content: { 'text/event-stream': { schema: z.string() } },
};
const streamResponses = {
  200: stream,
  ...refused,
  429: json(
    ApiErrorBody,
    'Four chat streams are already open for this person (`chat_stream_limit`)',
  ),
};
const common = { tags: ['agent'] };
const reads = { effect: 'read', idempotent: true, peopleOnly: 'A person’s own chats.' } as const;
const RunParam = IdParam.extend({ run: z.string().uuid().toLowerCase() });

const answer = (c: Context, id: string, { body, run }: agent.ChatStream) =>
  new Response(whileSignedIn(c, body, true), {
    headers: {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      'X-Accel-Buffering': 'no',
      ...(run ? { 'Content-Location': `/threads/${id}/runs/${run}` } : {}),
    },
  });

export function ownAgentRoutes() {
  const r = newRouter();
  r.use('/agent/threads/*', async (c, next) => {
    await agent.checkMayAsk(ctxOf(c));
    return next();
  });

  thin(r, IN_APP, 'get /agent', {
    ...common,
    operationId: 'getOwnAgent',
    summary: 'Get whether Ask Carrel is set up and on',
    'x-carrel': { ...reads, peopleOnly: 'A setting of the app.' },
    responses: { 200: json(OwnAgent), 401: errors[401] },
    run: (ctx) => agent.getOwnAgent(ctx),
  });

  thin(r, IN_APP, 'put /agent', {
    ...common,
    operationId: 'setOwnAgent',
    summary: 'Turn Ask Carrel on or off, or change what it may do',
    'x-carrel': {
      effect: 'change',
      idempotent: true,
      peopleOnly: 'Gives an agent access to the library, or ends it.',
    },
    description:
      'On makes an access token named “Ask Carrel” with this `scope` (`read` if left out) and gives it to LangSmith, ' +
      'where the agent runs. It isn’t returned. Off revokes it. On again, also with another `scope`, makes a new one.',
    request: bodyOf(SetOwnAgentRequest),
    responses: { 200: json(OwnAgent), ...refused },
    run: (ctx, { json }) => agent.setOwnAgent(ctx, json),
  });

  thin(r, IN_APP, 'get /agent/threads', {
    ...common,
    operationId: 'listChats',
    summary: 'List the chats with Ask Carrel, the last used first',
    'x-carrel': reads,
    responses: { 200: json(ChatsResponse), ...refused },
    run: async (ctx) => ({ items: await agent.listChats(ctx) }),
  });

  thin(r, IN_APP, 'get /agent/threads/{id}/state', {
    ...common,
    operationId: 'getChat',
    summary: 'Get the messages of a chat, and the questions that wait for an answer',
    'x-carrel': reads,
    request: { params: IdParam },
    responses: { 200: json(ChatState), ...refused },
    run: (ctx, { param }) => agent.chatState(ctx, param.id),
  });

  thin(r, IN_APP, 'get /agent/threads/{id}/runs', {
    ...common,
    operationId: 'listChatRuns',
    summary: 'List the answers in a chat that are being written, or wait',
    'x-carrel': reads,
    request: { params: IdParam, query: z.object({ status: z.enum(['running', 'pending']) }) },
    responses: { 200: json(z.array(ChatRun)), ...refused },
    run: (ctx, { param, query }) => agent.chatRuns(ctx, param.id, query.status),
  });

  r.openapi(
    route(IN_APP, {
      ...common,
      method: 'post',
      path: '/agent/threads/{id}/runs/stream',
      operationId: 'sendToChat',
      summary: 'Send a message to Ask Carrel, or answer its question',
      'x-carrel': { effect: 'add', idempotent: false, peopleOnly: 'A person asks, and it costs.' },
      description:
        'The app makes the id of a new chat. The answer goes on when the app closes: see `joinChat`.',
      request: { params: IdParam, ...bodyOf(SendToChatRequest) },
      responses: streamResponses,
    }),
    async (c) => {
      const { id } = c.req.valid('param');
      const sent = c.req.valid('json');
      return answer(c, id, await agent.sendToChat(ctxOf(c), id, sent, c.req.raw.signal));
    },
  );

  rawGet(
    r,
    IN_APP,
    {
      ...common,
      method: 'get',
      path: '/agent/threads/{id}/runs/{run}/stream',
      operationId: 'joinChat',
      summary: 'Follow an answer that is being written',
      'x-carrel': reads,
      description:
        'From now on, or after the event in the `Last-Event-ID` header; -1 is from its start.',
      request: { params: RunParam },
      responses: streamResponses,
    },
    async (c) => {
      // Hono discards the body of a HEAD response without cancelling the stream.
      if (c.req.method === 'HEAD')
        return new Response(null, { status: 405, headers: { Allow: 'GET' } });
      const at = RunParam.safeParse(c.req.param());
      if (!at.success) throw notFound('Chat not found.');
      const { id, run } = at.data;
      const last = /^[\d-]{1,40}$/.exec(c.req.header('last-event-id') ?? '')?.[0];
      return answer(c, id, await agent.joinChat(ctxOf(c), { id, run, last }, c.req.raw.signal));
    },
  );

  thin(r, IN_APP, 'post /agent/threads/{id}/stop', {
    ...common,
    operationId: 'stopChat',
    summary: 'Stop the answer that is being written, and keep its text so far',
    'x-carrel': { effect: 'change', idempotent: true, peopleOnly: 'A person’s own chats.' },
    request: { params: IdParam, ...bodyOf(StopChatRequest) },
    responses: { 200: json(OkResponse), ...refused },
    run: (ctx, { param, json }) => okAfter(agent.stopChat(ctx, param.id, json.text)),
  });

  thin(r, IN_APP, 'delete /agent/threads/{id}', {
    ...common,
    operationId: 'deleteChat',
    summary: 'Delete a chat for good',
    'x-carrel': { effect: 'delete', idempotent: true, peopleOnly: 'A person’s own chats.' },
    request: { params: IdParam },
    responses: { 200: json(OkResponse), ...refused },
    run: (ctx, { param }) => okAfter(agent.deleteChat(ctx, param.id)),
  });

  return r;
}
