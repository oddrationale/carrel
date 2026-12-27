/**
 * A Carrel server for the tests of Ask Carrel: a made-up library with one book, and the chat routes, which answer as
 * Carrel does (own-agent-answers.ts). A real server, because an answer comes in pieces: the test says which, and when.
 */
import { randomUUID } from 'node:crypto';
import { createServer, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { text } from 'node:stream/consumers';
import { API_LEVEL, API_LEVEL_HEADER } from '@carrel/client';

export const BOOK = '00000000-0000-4000-8000-000000000010';
const book = {
  id: BOOK,
  title: 'A Made-up Voyage',
  sortTitle: 'Made-up Voyage, A',
  authors: [{ id: '00000000-0000-4000-8000-000000000020', name: 'R. Example' }],
  coverColor: '#1f3a4d',
  hasEbook: true,
  hasAudiobook: false,
  addedAt: '2026-01-01T00:00:00.000Z',
  needsLook: false,
  shared: false,
  editions: [],
  tags: [],
  shelves: [],
  deck: { id: BOOK, cardCount: 0, dueCount: 0 },
  jobs: [],
  readAlong: null,
  derived: [],
};
const home = {
  continue: [],
  recentlyAdded: [book],
  total: 1,
  needsLookCount: 0,
  ownCount: 1,
  sharing: [],
  hasOtherPeople: false,
};

interface Message {
  id: string;
  type: string;
  content: string;
  [more: string]: unknown;
}
/** As LangGraph has a question of Carrel's (mcp/env.ts) */
interface Stop {
  id: string;
  value: object;
}
interface Run {
  id: string;
  events: string[];
  open: Set<ServerResponse>;
  ended: boolean;
}
interface Thread {
  id: string;
  title: string;
  messages: Message[];
  run?: Run;
  /** Its questions that wait for an answer */
  asks: Stop[];
}

export async function fakeCarrel() {
  const chats = new Map<string, Thread>();
  const fake = {
    url: '',
    role: 'owner',
    agent: { available: true, on: true, scope: 'read' },
    chats,
    /** What was asked, but for reading: the method, path and body */
    sent: [] as { method: string; path: string; body: any }[],
    /** Refuses to take a message with this */
    refuses: undefined as { status: number; code: string; message: string } | undefined,
    /** Nobody answers about chats */
    down: false,

    /** The chat that was written in last, and its answer */
    get chat() {
      return [...chats.values()].at(-1)!;
    },
    event(name: string, data: unknown) {
      const run = fake.chat.run!;
      const event = `event: ${name}\ndata: ${JSON.stringify(data)}\nid: ${run.events.length}\n\n`;
      run.events.push(event);
      for (const res of run.open) res.write(event);
    },
    /** Some more words of the answer */
    write(words: string, id = 'a1') {
      const { messages } = fake.chat;
      let m = messages.find((m) => m.id === id);
      if (!m) messages.push((m = { id, type: 'ai', content: '' }));
      m.content += words;
      const chunk = { id, type: 'AIMessageChunk', content: words };
      fake.event('messages', [chunk, { langgraph_node: 'model_request' }]);
    },
    /** It looks something up, and has found it */
    lookUp(name = 'search_library') {
      const calls = [{ id: 't1', name, args: { query: 'x' }, type: 'tool_call' }];
      fake.chat.messages.push({ id: 'a0', type: 'ai', content: '', tool_calls: calls });
      fake.event('values', { messages: fake.chat.messages });
    },
    found() {
      const found = { id: 'r1', type: 'tool', name: 'search_library', tool_call_id: 't1' };
      fake.chat.messages.push({ ...found, content: 'Found: one book' });
      fake.event('values', { messages: fake.chat.messages });
    },
    /** Carrel asks something before the agent goes on, and the answer stops there. */
    ask(...words: string[]) {
      fake.chat.asks = words.map((message, i) => ({
        id: `stop${i}`,
        value: {
          type: 'mcp_elicitation',
          server: 'carrel',
          tool: 'move_to_trash',
          arguments: { book_ids: ['b1'], ...(i ? { restore: true } : {}) },
          requests: { [`agree_${i}`]: { mode: 'form', message, requestedSchema: {} } },
        },
      }));
      fake.stopped();
    },
    stopped() {
      const { run, messages, asks } = fake.chat;
      fake.event('values', { messages, __interrupt__: asks });
      fake.event('end', { run_id: run!.id });
      fake.close();
    },
    end() {
      const { run, messages } = fake.chat;
      fake.event('values', { messages });
      fake.event('end', { run_id: run!.id });
      fake.close();
    },
    fail(error: string, message: string) {
      fake.event('error', { error, message });
      fake.close();
    },
    close() {
      const run = fake.chat.run!;
      run.ended = true;
      for (const res of run.open) res.end();
    },
    /** The connection ends, and the answer goes on. (Closed cleanly: so it looks when a server starts again.) */
    cut() {
      for (const res of fake.chat.run!.open) res.end();
    },
    stop: () => (server.closeAllConnections(), server.close()),
  };

  const server = createServer(async (req, res) => {
    const { pathname, searchParams } = new URL(req.url!, 'http://fake');
    const path = pathname.replace('/api/v1', '');
    const sent = await text(req);
    const body = sent ? JSON.parse(sent) : undefined;
    if (req.method !== 'GET') fake.sent.push({ method: req.method!, path, body });
    const json = (data: unknown, status = 200) => {
      res.writeHead(status, {
        'content-type': 'application/json',
        [API_LEVEL_HEADER]: String(API_LEVEL),
      });
      res.end(JSON.stringify(data));
    };
    const refuse = (status: number, code: string, message: string) =>
      json({ error: { code, message } }, status);

    if (path === '/events') return void res.writeHead(200, { 'content-type': 'text/event-stream' });
    if (path === '/me')
      return json({
        user: { id: 'u', name: 'Jo', email: 'jo@example.test', role: fake.role },
      });
    if (path === '/status')
      return json({
        serverName: 'Carrel',
        version: '9.9.9',
        setupNeeded: false,
        apiLevel: API_LEVEL,
      });
    if (path === '/settings') return json({ newCardsPerDay: 20, theme: 'system', timeZone: 'UTC' });
    if (path === '/study/summary') return json({ due: 0, minutes: 0, fromBooks: [] });
    if (path === '/library/home') return json(home);
    if (path === `/books/${BOOK}`) return json(book);
    if (path === '/books') return json({ items: [book], total: 1 });
    if (path === '/shelves') return json({ items: [], shared: [] });
    if (path === '/agent') {
      if (body) Object.assign(fake.agent, { scope: 'read' }, body);
      return json(fake.agent);
    }
    // (What else a page asks for is left out, and it shows without.)
    if (!path.startsWith('/agent/threads')) return refuse(404, 'not_found', 'Not here.');

    if (fake.down) return void req.socket.destroy();
    if (path === '/agent/threads')
      return json({
        items: [...chats.values()].map((c) => ({
          id: c.id,
          title: c.title,
          updatedAt: new Date(Date.now() - 3_700_000).toISOString(),
          busy: !!c.run && !c.run.ended,
        })),
      });
    const [, , , id, what, runId] = path.split('/') as string[];
    const stream = (run: Run, from: number) => {
      res.writeHead(200, {
        'content-type': 'text/event-stream',
        [API_LEVEL_HEADER]: String(API_LEVEL),
        'content-location': `/threads/${id}/runs/${run.id}`,
      });
      for (const e of run.events.slice(from)) res.write(e);
      if (run.ended) return res.end();
      run.open.add(res);
      res.on('close', () => run.open.delete(res));
    };
    let chat = chats.get(id!);
    if (what === 'runs' && runId === 'stream') {
      if (fake.refuses) return refuse(fake.refuses.status, fake.refuses.code, fake.refuses.message);
      if (body.command) {
        const answered = Object.keys(body.command.resume);
        if (!chat || !answered.every((a) => chat!.asks.some((q) => q.id === a)))
          return refuse(409, 'chat_changed', 'This chat has changed. Open it again.');
        chat.asks = chat.asks.filter((q) => !answered.includes(q.id));
      } else {
        const message = { type: 'human', id: randomUUID(), ...body.input.messages[0] };
        if (!chat)
          chats.set(id!, (chat = { id: id!, title: message.content, messages: [], asks: [] }));
        if (!chat.messages.some((m) => m.id === message.id)) chat.messages.push(message);
        // (As the agent does: what waited is left.)
        chat.asks = [];
      }
      const run = { id: randomUUID(), events: [], open: new Set<ServerResponse>(), ended: false };
      chat.run = run;
      stream(run, 0);
      fake.event('metadata', { run_id: run.id });
      return fake.event('values', { messages: chat.messages });
    }
    if (!chat) return refuse(404, 'not_found', 'Chat not found.');
    const { run } = chat;
    if (what === 'state')
      return json({
        // (Words that are still being written aren't kept yet.)
        values: { messages: chat.messages.filter((m) => m.id !== 'a1' || run?.ended !== false) },
        next: chat.asks.length ? ['tools'] : [],
        tasks: chat.asks.map((q) => ({ id: q.id, name: 'tools', interrupts: [q] })),
        checkpoint: { thread_id: id, checkpoint_id: 'c', checkpoint_ns: '' },
        created_at: '2027-01-01T00:00:00Z',
      });
    if (what === 'runs' && !runId)
      return json(
        run && !run.ended && searchParams.get('status') === 'running'
          ? [
              {
                run_id: run.id,
                status: 'running',
                created_at: '2027-01-01T00:00:00Z',
                kwargs: { stream_mode: ['values'], input: { messages: [] } },
              },
            ]
          : [],
      );
    if (what === 'runs' && path.endsWith('/stream') && run?.id === runId)
      return void stream(run, Number(req.headers['last-event-id'] ?? run.events.length - 1) + 1);
    if (what === 'stop') {
      chat.messages = chat.messages.filter((m) => m.id !== 'a1');
      if (body.text) chat.messages.push({ id: 'kept', type: 'ai', content: body.text });
      fake.close();
      return json({ ok: true });
    }
    if (req.method === 'DELETE') return (chats.delete(id!), json({ ok: true }));
    return refuse(404, 'not_found', 'No such endpoint.');
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  fake.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return fake;
}
