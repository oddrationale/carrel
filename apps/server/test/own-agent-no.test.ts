/**
 * A No in Ask Carrel, with what the agent really runs on: LangGraph and its MCP client. Only the model is
 * made up, and LangSmith's server, which here passes on what Carrel sends. On its own that client would call a tool once
 * more when a question is answered, so a No could make the change when Carrel has nothing to ask any more by then.
 */
import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { serve } from '@hono/node-server';
import { AIMessage, type BaseMessage } from '@langchain/core/messages';
import { fakeModel } from '@langchain/core/testing';
import { tool } from '@langchain/core/tools';
import { Command, interrupt, MemorySaver } from '@langchain/langgraph';
import { createReactAgent } from '@langchain/langgraph/prebuilt';
import { MCPAdapter } from '@langchain/mcp-adapters';
import { Hono } from 'hono';
import { z } from 'zod';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vite-plus/test';
import { chatState, sendToChat } from '../src/services/own-agent.js';
import { shareBook, stopSharingBook } from '../src/services/sharing.js';
import { checkRequest } from '../src/services/paid-audio.js';
import { createAccessToken } from '../src/services/tokens.js';
import { app, asOwner, ctx, library, owner, reset, startWorld, stopWorld } from './access-world.js';

const listen = (fetch: Hono['fetch']) => {
  const server = serve({ fetch, port: 0, hostname: '127.0.0.1' });
  return { server, url: () => `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
};
type Listening = ReturnType<typeof listen>;
let carrel: Listening;
let langsmith: Listening;
let model: ReturnType<typeof fakeModel>;
let graph: ReturnType<typeof createReactAgent>;
let chat: string;
let me: typeof owner.ctx;

/** An agent that gets a part of the work, and needs a Yes in the middle of it */
const helper = tool(
  () => String(interrupt({ requests: { agree_1: { message: 'Delete the second one?' } } })),
  { name: 'task', description: 'Hands work on', schema: z.object({}) },
);

const seen = (m: BaseMessage) => ({
  type: m.getType(),
  content: m.content,
  ...(m as { tool_calls?: object; tool_call_id?: string; status?: string }),
});

beforeAll(async () => {
  await startWorld('own_agent_no');
  carrel = listen(app.fetch as Hono['fetch']);
  const thread = (id: string) => ({ configurable: { thread_id: id } });
  const state = async (id: string) => {
    const { values, tasks, next } = await graph.getState(thread(id));
    const plain = (v: any) => v && { messages: ((v.messages ?? []) as BaseMessage[]).map(seen) };
    return {
      values: plain(values),
      next,
      tasks: tasks.map((t: any) => ({ ...t, result: plain(t.result) })),
      created_at: null,
    };
  };
  const server = new Hono();
  server.post('/threads', async (c) => {
    const { thread_id } = await c.req.json<any>();
    const { tasks } = await state(thread_id);
    const waits = tasks.some((t: any) => t.interrupts.length);
    return c.json({ thread_id, status: waits ? 'interrupted' : 'idle' });
  });
  server.get('/threads/:id/state', async (c) => c.json(await state(c.req.param('id'))));
  server.post('/threads/:id/state', async (c) => {
    const { values, as_node } = await c.req.json<any>();
    await graph.updateState(thread(c.req.param('id')), values, as_node);
    return c.json({});
  });
  server.post('/threads/:id/runs/stream', async (c) => {
    const { input, command } = await c.req.json<any>();
    await graph.invoke(command ? new Command(command) : input, thread(c.req.param('id')));
    return c.body('event: end\ndata: {}\n\n');
  });
  langsmith = listen(server.fetch);
});
afterAll(async () => {
  for (const s of [carrel, langsmith]) s?.server.close();
  await stopWorld();
});

beforeEach(async () => {
  await reset();
  await ctx.sql`delete from access_tokens where own_agent`;
  const { token } = await createAccessToken(
    owner.ctx,
    { name: 'Ask Carrel', scope: 'write' },
    { ownAgent: true },
  );
  const mcp = new MCPAdapter({
    prefixToolNameWithServerName: false,
    servers: {
      carrel: {
        transport: 'http',
        url: `${carrel.url()}/mcp?audio=1`,
        headers: { authorization: `Bearer ${token}` },
      },
    },
  });
  model = fakeModel();
  graph = createReactAgent({
    llm: model,
    // A task for each call, as LangChain's agents have
    version: 'v2',
    tools: [...(await mcp.getTools()), helper],
    checkpointer: new MemorySaver(),
  }) as typeof graph;
  chat = randomUUID();
  const url = langsmith.url();
  const agent = { url, api: url, secret: 'fake', key: 'fake', workspace: 'fake' };
  me = { ...owner.ctx, config: { ...owner.ctx.config, agent } };
});

/** What the model says next: calls, and then these words */
const next = (...calls: [name: string, args: Record<string, unknown>][]) => {
  if (calls.length) model.respondWithTools(calls.map(([name, args]) => ({ name, args })));
  model.respond(new AIMessage('All right.'));
};
const send = async (sent: Parameters<typeof sendToChat>[2]) =>
  new Response((await sendToChat(me, chat, sent, new AbortController().signal)).body).text();
const say = (content: string) => send({ input: { messages: [{ content }] } });
const waiting = async () =>
  (await chatState(me, chat)).tasks.flatMap((t) =>
    t.interrupts.map((q: any) => {
      const [[key, { message }]] = Object.entries<any>(q.value.requests) as [[string, any]];
      return { id: q.id as string, key, words: message as string };
    }),
  );
const answer = async (action: 'accept' | 'decline', q?: Awaited<ReturnType<typeof waiting>>[0]) => {
  const { id, key } = q ?? (await waiting())[0]!;
  return send({ command: { resume: { [id]: { responses: { [key]: { action } } } } } });
};
/** What the model was told about its calls */
const results = async () =>
  ((await (await fetch(`${langsmith.url()}/threads/${chat}/state`)).json()) as any).values.messages
    .filter((m: any) => m.type === 'tool')
    .map((m: any) => ({ text: JSON.stringify(m.content), status: m.status }));
const books = async () => (await asOwner('GET', '/books')).items.map((b: any) => b.id).sort();

const merge = () =>
  ['move_files', { book_id: library.other, from_book_ids: [library.book], as: 'companion' }] as [
    string,
    Record<string, unknown>,
  ];
const stopSharing = () =>
  ['set_sharing', { book_ids: [library.book], shared: false }] as [string, Record<string, unknown>];

it('a Yes makes the change', async () => {
  const [before] = [await books()];
  await shareBook(owner.ctx, library.book);
  next(merge());
  await say('Put them together');
  expect(await waiting()).toHaveLength(1);
  await answer('accept');
  expect(await books()).toHaveLength(before.length - 1);
});

it('after a No it isn’t made, also when Carrel has nothing to ask any more', async () => {
  const before = await books();
  await shareBook(owner.ctx, library.book);
  next(merge());
  await say('Put them together');
  const [q] = await waiting();
  await stopSharingBook(owner.ctx, library.book);
  await answer('decline', q);
  expect(await books()).toEqual(before);
  expect(await waiting()).toEqual([]);
  const [said, ...more] = await results();
  expect(more).toEqual([]);
  expect(said!.text).toContain('they said no');
  expect(said!.text).toContain(q!.words.split('\n')[0]!.slice(0, 20).replaceAll('"', '\\"'));
  expect(said!.status).not.toBe('error');
  // The model went on with it, and the same No once more does nothing.
  expect((await chatState(me, chat)).values.messages.at(-1)).toMatchObject({ type: 'ai' });
  await expect(answer('decline', q)).rejects.toMatchObject({ code: 'chat_changed' });
  // Asked for anew it's done.
  next(merge());
  await say('Do it after all');
  expect(await books()).toHaveLength(before.length - 1);
});

it('a No to one of two makes neither of them, and the model may ask for the other again', async () => {
  const before = await books();
  await shareBook(owner.ctx, library.book);
  next(stopSharing(), merge());
  await say('Stop sharing it, and put them together');
  const questions = await waiting();
  expect(questions).toHaveLength(2);
  await answer('decline', questions[1]);
  expect(await books()).toEqual(before);
  expect(await waiting()).toEqual([]);
  expect((await asOwner('GET', `/books/${library.book}`)).shared).toBe(true);
  const said = await results();
  expect(said).toHaveLength(2);
  for (const r of said) expect(r.text).toContain('No other call that waited was made');
});

it('a No keeps what an earlier Yes did, and the model knows', async () => {
  const before = await books();
  await shareBook(owner.ctx, library.book);
  // (Deleting always asks, so it still waits after the Yes.)
  next(stopSharing(), ['move_to_trash', { book_ids: [library.other] }]);
  await say('Stop sharing the one, and delete the other');
  const questions = await waiting();
  await answer('accept', questions[0]);
  const left = await waiting();
  expect(left).toHaveLength(1);
  await answer('decline', left[0]);
  expect(await books()).toEqual(before);
  expect((await asOwner('GET', `/books/${library.book}`)).shared).toBeFalsy();
  const [yes, no] = await results();
  expect(yes!.text).not.toContain('not done');
  expect(no!.text).toContain('they said no');
});

it('a message instead of an answer does the same', async () => {
  const before = await books();
  await shareBook(owner.ctx, library.book);
  next(merge());
  await say('Put them together');
  await stopSharingBook(owner.ctx, library.book);
  await say('yes');
  expect(await books()).toEqual(before);
  expect((await results())[0]!.text).toContain('wrote the next message instead');
});

it('the same No from two tabs at once is one result', async () => {
  await shareBook(owner.ctx, library.book);
  next(merge());
  model.respond(new AIMessage('All right.'));
  await say('Put them together');
  const [q] = await waiting();
  await Promise.allSettled([answer('decline', q), answer('decline', q)]);
  expect(await results()).toHaveLength(1);
});

it('says that a part of what another agent did may be done', async () => {
  next(['task', {}]);
  await say('Delete both');
  await answer('decline');
  const { text } = (await results())[0]!;
  expect(text).toContain('This was not done. Earlier steps of this task may have been done.');
  expect(text).toContain('Delete the second one?');
});

// ---------------------------------------------------------------- money (services/paid-audio.ts)

const narrate = (usd = 9.2, more = {}) =>
  ['ask_about_cost', { edition_id: library.ebook, work: 'narrate', max_usd: usd, ...more }] as [
    string,
    Record<string, unknown>,
  ];
/** Whether a piece of text may go out to be read aloud */
const piece = (where = chat) => {
  const body = {
    model: 'fish-audio/s3-pro',
    voice: '0'.repeat(32),
    input: 'Hello.',
    response_format: 'mp3',
  };
  const headers = { Host: ['openrouter.ai'], 'Content-Type': ['application/json'] };
  const request = {
    method: 'POST',
    url: 'https://openrouter.ai/api/v1/audio/speech',
    headers,
    body_base64: Buffer.from(JSON.stringify(body)).toString('base64'),
  };
  return checkRequest(ctx, where, JSON.stringify({ host: 'openrouter.ai', port: 443, request }));
};

it('money can be spent after a Yes in the chat, once for each', async () => {
  next(narrate());
  await say('Read it to me');
  const [q] = await waiting();
  expect(q!.words).toMatch(
    /^Narrate “.* Nights by .*” for up to \$9\.20\?\nThe text goes to a paid service\.$/,
  );
  expect(await piece()).toBe(false);
  await answer('accept', q);
  expect((await results()).at(-1)!.text).toContain('You can spend up to $9.20.');
  expect(await piece()).toBe(true);
  expect(await piece(randomUUID())).toBe(false);
  // The same again is another question, and until it has its own Yes, the first one counts.
  next(narrate());
  await say('Once more');
  const [again] = await waiting();
  expect(again!.key).not.toBe(q!.key);
  await answer('decline', again);
  const all = await ctx.sql`select chat_id, opened_at from audio_allowances order by created_at`;
  expect(all.map((a) => !!a.opened_at)).toEqual([true, false]);
  expect(all[1]!.chat_id).toBeNull();
});

it('no money after a No, or a message instead of an answer', async () => {
  next(narrate(0.301, { chapters: 1, voice: 'Laura' }));
  await say('Read me a chapter');
  expect((await waiting())[0]!.words).toMatch(
    /^Narrate 1 chapter of “.*” with Laura’s voice for up to \$0\.31\?/,
  );
  await answer('decline');
  expect(await piece()).toBe(false);
  next(narrate());
  await say('Read it');
  await say('yes');
  expect(await piece()).toBe(false);
});

it('a yes that only the agent tells of is none', async () => {
  next(narrate());
  await say('Read it');
  const [q] = await waiting();
  // As if the agent's own server had been told to go on, past Carrel
  const accept = { responses: { [q!.key]: { action: 'accept', content: {} } } };
  model.respond(new AIMessage('All right.'));
  await graph.invoke(new Command({ resume: { [q!.id]: accept } }), {
    configurable: { thread_id: chat },
  });
  expect((await results()).at(-1)!.text).toContain('hasn’t said yes');
  expect(await piece()).toBe(false);
});

it('narrates ebooks, transcribes audiobooks, and nothing for too much', async () => {
  next(
    narrate(1, { work: 'transcribe' }),
    narrate(1, { edition_id: library.audiobook }),
    narrate(51),
    narrate(1, { edition_id: randomUUID() }),
  );
  await say('Try');
  expect(await waiting()).toEqual([]);
  expect((await results()).map((r: { status: string }) => r.status)).toEqual(
    Array(4).fill('error'),
  );
  expect(await ctx.sql`select 1 from audio_allowances`).toHaveLength(0);
});
