/**
 * LangSmith for tests, in this process: its list of people's secrets, and the server that the agent runs on. As careless
 * as the real ones may be: every answer about a chat also has the secret that came with the request.
 */
import { randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { text } from 'node:stream/consumers';
import type { AgentConfig } from '../src/config.js';

interface Thread {
  owner: string;
  title: string;
  messages: object[];
  latest?: string;
  run?: { id: string; ends: (() => void)[] } | undefined;
  /** The names of its computers */
  boxes?: string[];
}
interface Asked {
  method: string;
  path: string;
  body: any;
  user: string | undefined;
  headers: IncomingMessage['headers'];
}

export const SECRET = 'fake-ingress-secret-0123456789-abcdef';
export const KEY = 'fake-langsmith-key';
const RUN = /^\/threads\/([^/]+)\/runs\/([^/]+)\/(stream|cancel)$/;

export class FakeLangSmith {
  /** Everything that was asked, in order */
  asked: Asked[] = [];
  /** The tokens it keeps, by person */
  kept = new Map<string, { id: string; value: string }>();
  threads = new Map<string, Thread>();
  /** All computers of the workspace, by name: when each was made, and what the agent wrote on it */
  boxes = new Map<string, { created_at: string; labels?: Record<string, string> }>();
  /** Answers with this status where the method and path match */
  broken: { at: RegExp; status: number } | undefined;
  /** Keeps answers going until they are stopped */
  slow = false;
  /** What answers end with instead */
  fails: object | undefined;
  /** Secrets are only stored once this is done */
  waits: Promise<void> | undefined;
  private server = createServer((req, res) => void this.answer(req, res));

  async start() {
    await new Promise<void>((done) => this.server.listen(0, '127.0.0.1', done));
    return this;
  }
  stop() {
    this.server.closeAllConnections();
    this.server.close();
  }
  reset() {
    this.asked = [];
    this.kept.clear();
    this.threads.clear();
    this.boxes.clear();
    this.broken = undefined;
    this.slow = false;
    this.waits = undefined;
    this.fails = undefined;
  }
  config(): AgentConfig {
    const url = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
    return { url, api: url, secret: SECRET, key: KEY, workspace: 'fake-workspace' };
  }

  private async answer(req: IncomingMessage, res: ServerResponse) {
    const { method = '', headers } = req;
    const url = new URL(req.url!, 'http://fake');
    const path = url.pathname;
    const sent = await text(req);
    const body = sent ? JSON.parse(sent) : undefined;
    const user = headers['x-mda-user-id'] as string | undefined;
    this.asked.push({ method, path, body, user, headers });
    const json = (status: number, data?: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(data === undefined ? '' : JSON.stringify(data));
    };
    if (this.broken?.at.test(`${method} ${path}`))
      return json(this.broken.status, { detail: `no, ${SECRET} ${KEY}` });

    if (path.startsWith('/v1/agent-auth/')) {
      if (headers['x-api-key'] !== KEY) return json(403, {});
      const [, , , what, id] = path.split('/');
      if (what === 'principals') return json(200, { principal: { id: `p-${body.subject}` } });
      if (what === 'connections') {
        await this.waits;
        const { owner_id, value } = body.credential;
        if (this.kept.has(owner_id)) return json(409, {});
        this.kept.set(owner_id, { id: randomUUID(), value });
        return json(201, {});
      }
      if (method === 'GET')
        return json(200, {
          // (Everyone's, whatever was asked for.)
          items: [...this.kept].map(([owner_id, k]) => ({ credential_id: k.id, owner_id })),
        });
      for (const [owner, k] of this.kept) if (k.id === id) this.kept.delete(owner);
      return json(204);
    }

    if (path.startsWith('/v2/sandboxes/boxes')) {
      if (headers['x-api-key'] !== KEY) return json(403, {});
      const name = path.split('/')[4];
      if (method === 'DELETE') return json(this.boxes.delete(name!) ? 204 : 404);
      const [limit, offset] = ['limit', 'offset'].map((n) => Number(url.searchParams.get(n)));
      const [key, value] = url.searchParams.get('label')?.split('=') ?? [];
      const all = [...this.boxes]
        .filter(([, b]) => !key || b.labels?.[key] === value)
        .map(([name, b]) => ({ name, ...b }));
      return json(200, { sandboxes: all.slice(offset, offset! + limit!) });
    }

    if (headers['x-mda-ingress-secret'] !== SECRET || !user) return json(401, {});
    // What LangGraph's development server really does with the headers.
    const config = { configurable: { 'x-mda-ingress-secret': SECRET, 'x-mda-user-id': user } };
    const metadata = { ...config.configurable, owner: user };
    const binding = ({ boxes }: Thread) =>
      boxes && {
        ls_mda_sandbox_binding: {
          v: 1,
          sandboxes: Object.fromEntries(boxes.map((b) => [b, { id: 'x', bound_at: 'then' }])),
        },
      };
    if (path === '/threads') {
      const there = this.threads.get(body.thread_id);
      if (there && there.owner !== user) return json(404, {});
      if (!there)
        this.threads.set(body.thread_id, { owner: user, title: body.metadata.title, messages: [] });
      return json(200, { thread_id: body.thread_id, config });
    }
    if (path === '/threads/search')
      return json(
        200,
        [...this.threads]
          .filter(([id, t]) => t.owner === user && (!body.ids || body.ids.includes(id)))
          .slice(body.offset, (body.offset ?? 0) + body.limit)
          .map(([thread_id, t]) => ({
            thread_id,
            updated_at: '2027-01-01T00:00:00.123456+00:00',
            status: t.run ? 'busy' : 'idle',
            metadata: { ...metadata, title: t.title, ...binding(t) },
            config,
          })),
      );

    const id = path.split('/')[2]!;
    const thread = this.threads.get(id);
    if (thread?.owner !== user) return json(404, {});
    if (method === 'DELETE') {
      this.threads.delete(id);
      return json(204);
    }
    if (method === 'GET' && path === `/threads/${id}`)
      return json(200, { thread_id: id, metadata: { ...metadata, ...binding(thread) }, config });
    if (path.endsWith('/state')) {
      if (method === 'POST') thread.messages.push(...body.values.messages);
      return json(200, {
        values: { messages: thread.messages, files: {} },
        next: [],
        tasks: [{ id: 't', name: 'tools', interrupts: [QUESTION], state: config }],
        metadata,
        config,
        checkpoint: { thread_id: id, checkpoint_id: 'c', checkpoint_ns: '' },
        created_at: '2027-01-01T00:00:00Z',
      });
    }
    if (method === 'GET' && path.endsWith('/runs')) {
      const { run } = thread;
      if (!run || url.searchParams.get('status') !== 'running') return json(200, []);
      const kwargs = { config, stream_mode: ['values'], input: { messages: [] } };
      const more = { thread_id: id, status: 'running', created_at: '2027-01-01T00:00:00Z' };
      return json(200, [{ run_id: run.id, ...more, metadata, kwargs }]);
    }
    const detail = /^\/threads\/[^/]+\/runs\/([^/]+)$/.exec(path);
    if (method === 'GET' && detail) {
      const found = [...this.threads].find(([, t]) => t.latest === detail[1]);
      return found ? json(200, { run_id: detail[1], thread_id: found[0], config }) : json(404, {});
    }
    const [, , runId, does] = RUN.exec(path) ?? [];
    if (does === 'cancel') {
      if (thread.run?.id !== runId) return json(404, {});
      const { ends } = thread.run!;
      thread.run = undefined;
      for (const end of ends) end();
      return json(200);
    }

    // An answer, a new one or one that is joined.
    const run = runId ?? randomUUID();
    if (!runId) thread.latest = run;
    if (body?.input) thread.messages.push(...body.input.messages);
    res.writeHead(200, {
      'content-type': 'text/event-stream',
      'content-location': `/threads/${id}/runs/${run}`,
      'x-secret': SECRET,
    });
    let n = 0;
    const event = (name: string, data: unknown) =>
      res.write(`event: ${name}\ndata: ${JSON.stringify(data)}\nid: 1798339481726-${n++}\n\n`);
    event('metadata', { run_id: run, config });
    event('updates', { 'x.before_agent': metadata });
    event('surprise', metadata);
    event('messages', [
      { ...HELLO, response_metadata: metadata },
      { ...metadata, langgraph_node: 'm' },
    ]);
    res.write(': heartbeat\n\n');
    res.write(`event: constructor\ndata: {"a":"${SECRET}"}\n\n`);
    res.write(`event: values\ndata: ${SECRET}\n\n`);
    if (this.fails) {
      event('error', this.fails);
      return res.end();
    }
    // In pieces, and in the middle of a letter
    const last = Buffer.from(
      `event: values\r\ndata: ${JSON.stringify({ messages: [...thread.messages, HELLO], __interrupt__: [{ ...QUESTION, config }], config })}\r\n\r\n`,
    );
    const half = last.indexOf('é') + 1;
    const finish = () =>
      res.end(`event: end\ndata: ${JSON.stringify({ run_id: run, status: 'success' })}\n\n`);
    if (this.slow) (thread.run ??= { id: run, ends: [] }).ends.push(finish);
    res.write(last.subarray(0, half));
    setTimeout(() => {
      res.write(last.subarray(half));
      if (!this.slow) {
        thread.messages.push(HELLO);
        finish();
      }
    }, 20);
  }
}

export const HELLO = { id: 'm1', type: 'ai', content: 'Bonjour, café!' };
export const QUESTION = { id: 'a1b2', value: { requests: { k: { message: 'Really?' } } } };
