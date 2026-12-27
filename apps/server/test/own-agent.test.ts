/** Ask Carrel: turning it on and off, whose chats are whose, and that no secret gets out. LangSmith is a fake one. */
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vite-plus/test';
import { createApp } from '../src/api/app.js';
import { agentFromEnv } from '../src/config.js';
import { signOutOthers } from '../src/services/sign-in.js';
import {
  checkAccessToken,
  checkLink,
  createAccessToken,
  signLink,
} from '../src/services/tokens.js';
import { deleteLeftPeople } from '../src/services/leaving.js';
import { deleteLostComputers } from '../src/services/own-agent.js';
import { removePerson } from '../src/services/people.js';
import { asSystem } from '../src/services/system-viewer.js';
import { ctx, other, owner, reset, startWorld, stopWorld } from './access-world.js';
import { FakeLangSmith, HELLO, KEY, QUESTION, SECRET } from './fake-langsmith.js';

const fake = new FakeLangSmith();
let app: ReturnType<typeof createApp>;
/** All that went to the log or to an app */
let told = '';

beforeAll(async () => {
  await Promise.all([startWorld('own_agent'), fake.start()]);
});
afterAll(async () => {
  fake.stop();
  await stopWorld();
});
beforeEach(async () => {
  vi.restoreAllMocks();
  await reset();
  await ctx.sql`delete from access_tokens where own_agent`;
  await ctx.sql`update users set ask_carrel_allowed = false`;
  fake.reset();
  told = '';
  for (const to of ['log', 'warn', 'error'] as const)
    vi.spyOn(console, to).mockImplementation((...a) => void (told += `${a.join(' ')}\n`));
  app = createApp({ ...ctx, config: { ...ctx.config, agent: fake.config() } });
});

async function call(method: string, path: string, body?: unknown, bearer = owner.session) {
  const res = await app.request(`/api/v1/agent${path}`, {
    method,
    headers: { authorization: `Bearer ${bearer}`, 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await res.text();
  told += text + JSON.stringify([...res.headers]);
  const json = /json/.test(res.headers.get('content-type') ?? '') ? JSON.parse(text) : undefined;
  return { status: res.status, text, json, code: json?.error?.code, headers: res.headers };
}
const message = (content: string) => ({ input: { messages: [{ type: 'human', content }] } });
const send = (id: string, body: unknown = message('Hello'), bearer?: string) =>
  call('POST', `/threads/${id}/runs/stream`, body, bearer);
const tokens = () => ctx.sql<{ id: string; name: string; scope: string }[]>`
  select id, name, scope from access_tokens where own_agent`;
const kept = () => [...fake.kept.values()].map((k) => k.value);
const events = (text: string) =>
  text
    .split('\n\n')
    .filter((e) => e.startsWith('event:'))
    .map((e) => ({
      name: /^event: (.*)/.exec(e)![1],
      data: JSON.parse(/^data: (.*)/m.exec(e)![1]!),
      id: /^id: (.*)/m.exec(e)?.[1],
    }));

describe('turning it on and off', () => {
  it('gives LangSmith a Read only token of the owner, and nobody else', async () => {
    expect((await call('GET', '')).json).toEqual({ available: true, on: false });
    expect((await call('PUT', '', { on: true })).json).toEqual({
      available: true,
      on: true,
      scope: 'read',
    });
    const [token] = kept();
    expect(await checkAccessToken(ctx, token!)).toMatchObject({
      tokenName: 'Ask Carrel',
      scope: 'read',
      user: { id: owner.id },
    });
    const listed = await app.request('/api/v1/access-tokens', {
      headers: { authorization: `Bearer ${owner.session}` },
    });
    expect(((await listed.json()) as any).items).toContainEqual(
      expect.objectContaining({ name: 'Ask Carrel', scope: 'read' }),
    );
    expect(told).not.toContain(token);
  });

  it('makes a new token each time, and the old one ends', async () => {
    await call('PUT', '', { on: true });
    const [old] = kept();
    await call('PUT', '', { on: true });
    expect(kept()).toHaveLength(1);
    expect(kept()[0]).not.toBe(old);
    expect(await checkAccessToken(ctx, old!)).toBeNull();
    expect(await tokens()).toHaveLength(1);
  });

  it('makes a new token for another access, and only a person can choose it', async () => {
    await call('PUT', '', { on: true });
    const [old] = kept();
    const full = { on: true, scope: 'write' };
    expect((await call('PUT', '', full, old)).status).toBe(403);
    expect((await call('PUT', '', full)).json).toEqual({ available: true, ...full });
    expect(await checkAccessToken(ctx, old!)).toBeNull();
    expect(await checkAccessToken(ctx, kept()[0]!)).toMatchObject({
      scope: 'write',
      ownAgent: true,
    });
    expect((await call('GET', '')).json).toEqual({ available: true, ...full });
    expect((await call('PUT', '', { on: true })).json.scope).toBe('read');
    expect(await tokens()).toHaveLength(1);
  });

  it('leaves other people’s tokens at LangSmith alone', async () => {
    fake.kept.set('p-someone', { id: 'theirs', value: 'x' });
    await call('PUT', '', { on: true });
    await call('PUT', '', { on: false });
    expect([...fake.kept.keys()]).toEqual(['p-someone']);
  });

  it('is off when the token can’t be stored, also when it was on before', async () => {
    for (const at of [/POST .*principals/, /GET .*credentials/, /DELETE/, /POST .*connections/])
      for (const status of [403, 404, 409, 500]) {
        fake.broken = undefined;
        await call('PUT', '', { on: true });
        const [old] = kept();
        fake.broken = { at, status };
        expect((await call('PUT', '', { on: true })).code, String(at)).toBe('agent_unavailable');
        expect((await call('GET', '')).json.on).toBe(false);
        expect(await tokens()).toEqual([]);
        for (const t of [old, ...kept()]) expect(await checkAccessToken(ctx, t!)).toBeNull();
      }
  });

  it('revokes the token when it’s turned off, whatever LangSmith does', async () => {
    await call('PUT', '', { on: true });
    const [token] = kept();
    fake.broken = { at: /./, status: 500 };
    expect((await call('PUT', '', { on: false })).json).toEqual({ available: true, on: false });
    expect(await checkAccessToken(ctx, token!)).toBeNull();
  });

  it('stays off when that comes while LangSmith still stores the token, and on when it’s the last word', async () => {
    const revoke = async () => {
      const [t] = await tokens();
      await app.request(`/api/v1/access-tokens/${t!.id}`, {
        method: 'DELETE',
        headers: { authorization: `Bearer ${owner.session}` },
      });
    };
    for (const [last, stays] of [
      [() => call('PUT', '', { on: false }), false],
      [revoke, false],
      [() => call('PUT', '', { on: true }), true],
    ] as const) {
      fake.asked = [];
      let go = () => {};
      fake.waits = new Promise((done) => (go = done));
      const first = call('PUT', '', { on: true });
      await vi.waitFor(() => expect(fake.asked.at(-1)?.path).toMatch(/connections$/));
      const [waiting] = await tokens();
      const second = last();
      // It has ended before LangSmith answers.
      await vi.waitFor(async () => expect(await tokens()).not.toContainEqual(waiting));
      go();
      expect((await first).status).toBe(200);
      await second;
      expect((await call('GET', '')).json.on).toBe(stays);
      if (stays) expect(await checkAccessToken(ctx, kept()[0]!)).not.toBeNull();
      else expect(await tokens()).toEqual([]);
    }
  });

  it('is off once the token is revoked in Connections, or with all agents', async () => {
    await call('PUT', '', { on: true });
    const [t] = await tokens();
    await app.request(`/api/v1/access-tokens/${t!.id}`, {
      method: 'DELETE',
      headers: { authorization: `Bearer ${owner.session}` },
    });
    expect((await call('GET', '')).json.on).toBe(false);
    expect((await send(randomUUID())).code).toBe('agent_off');

    await call('PUT', '', { on: true });
    const [s] = await ctx.sql<
      { id: string }[]
    >`select id from sessions where user_id = ${owner.id}`;
    await signOutOthers(owner.ctx, s!.id, true);
    expect(await tokens()).toEqual([]);
  });

  it('ends with the person', async () => {
    const config = { ...ctx.config, agent: { ...fake.config(), members: true } };
    await ctx.sql`update users set ask_carrel_allowed = true where id = ${other.id}::uuid`;
    const more = { ownAgent: true };
    const { token } = await createAccessToken(
      { ...other.ctx, config },
      { name: 'Ask Carrel', scope: 'read' },
      more,
    );
    expect(await checkAccessToken({ ...ctx, config }, token)).not.toBeNull();
    await removePerson(owner.ctx, other.id);
    expect(await checkAccessToken(ctx, token)).toBeNull();
    expect(await tokens()).toEqual([]);
  });
});

describe('when a removed account expires', () => {
  const clean = () =>
    deleteLeftPeople(
      asSystem({ ...ctx, config: { ...ctx.config, agent: fake.config() } }, 'clean-up'),
    );
  const remains = async () =>
    (await ctx.sql`select 1 from users where id = ${other.id}::uuid`).length;

  beforeEach(async () => {
    await removePerson(owner.ctx, other.id);
    await ctx.sql`update users set removed_at = now() - interval '31 days' where id = ${other.id}::uuid`;
  });

  it('deletes an account with no chats', async () => {
    expect(await clean()).toBe(1);
    expect(await remains()).toBe(0);
  });

  it('keeps the id on failure and resumes through the last page with member access off', async () => {
    const mine = randomUUID();
    fake.threads.set(mine, { owner: owner.id, title: '', messages: [] });
    const ids = Array.from({ length: 103 }, () => randomUUID());
    for (const id of ids) {
      const name = `carrel--${id}`;
      fake.boxes.set(name, { created_at: new Date().toISOString() });
      fake.threads.set(id, { owner: other.id, title: '', messages: [], boxes: [name] });
    }
    fake.broken = { at: new RegExp(`DELETE /threads/${ids[1]}`), status: 503 };
    expect(await clean()).toBe(0);
    expect(await remains()).toBe(1);
    expect(fake.threads.has(ids[0]!)).toBe(false);
    expect(fake.threads.has(ids[1]!)).toBe(true);
    fake.broken = undefined;
    expect(await clean()).toBe(1);
    expect(await remains()).toBe(0);
    expect([...fake.threads.keys()]).toEqual([mine]);
    expect(fake.boxes.size).toBe(0);
  }, 30000);
});

describe('who may use it', () => {
  const id = randomUUID();
  const all: [string, string, unknown?][] = [
    ['GET', ''],
    ['PUT', '', { on: true }],
    ['GET', '/threads'],
    ['GET', `/threads/${id}/state`],
    ['GET', `/threads/${id}/runs?status=running`],
    ['POST', `/threads/${id}/runs/stream`, message('Hello')],
    ['GET', `/threads/${id}/runs/${id}/stream`],
    ['POST', `/threads/${id}/stop`, {}],
    ['DELETE', `/threads/${id}`],
  ];

  it('keeps members out by default, and never accepts access tokens', async () => {
    await call('PUT', '', { on: true });
    const [own] = kept();
    fake.asked = [];
    for (const [method, path, body] of all) {
      const ask = (bearer: string) => call(method, path, body, bearer);
      if (method === 'GET' && !path)
        expect((await ask(other.session)).json).toEqual({ available: false, on: false });
      else expect((await ask(other.session)).status).toBe(403);
      for (const who of [owner.readToken, owner.writeToken, own!])
        expect((await ask(who)).status, `${method} ${path}`).toBe(403);
      expect((await ask('nobody')).status).toBe(401);
    }
    expect(fake.asked).toEqual([]);
  });

  const grant = (allowed: boolean, bearer = owner.session, id = other.id) =>
    app.request(`/api/v1/people/${id}/ask-carrel`, {
      method: 'PUT',
      headers: { authorization: `Bearer ${bearer}`, 'content-type': 'application/json' },
      body: JSON.stringify({ allowed }),
    });
  const people = async () => {
    const res = await app.request('/api/v1/people', {
      headers: { authorization: `Bearer ${owner.session}` },
    });
    return ((await res.json()) as { people: { id: string; askCarrelAllowed?: boolean }[] }).people;
  };
  const members = (enabled: boolean) => {
    const config = { ...ctx.config, agent: { ...fake.config(), members: enabled } };
    const appCtx = { ...ctx, config };
    delete appCtx.streams;
    app = createApp(appCtx);
    return appCtx;
  };

  it('requires the server setting, an admin grant and the person’s own choice', async () => {
    expect((await grant(true)).status).toBe(404);
    expect((await people()).every((p) => p.askCarrelAllowed === undefined)).toBe(true);
    const enabled = members(true);
    expect((await people()).find((p) => p.id === other.id)?.askCarrelAllowed).toBe(false);
    expect((await people()).find((p) => p.id === owner.id)?.askCarrelAllowed).toBeUndefined();
    for (const bearer of [owner.writeToken, other.session])
      expect((await grant(true, bearer)).status).toBe(403);
    expect((await grant(true, owner.session, owner.id)).status).toBe(404);
    expect((await call('PUT', '', { on: true }, other.session)).status).toBe(403);
    expect((await grant(true)).status).toBe(200);
    expect((await call('GET', '', undefined, other.session)).json).toEqual({
      available: true,
      on: false,
    });
    expect((await send(id, message('Hi'), other.session)).code).toBe('agent_off');
    await call('PUT', '', { on: true, scope: 'write' }, other.session);
    await call('PUT', '', { on: true });
    const token = fake.kept.get(`p-${other.id}`)!.value;
    const connection = await checkAccessToken(enabled, token);
    expect(connection?.user.id).toBe(other.id);
    const { key } = signLink(enabled, connection!.tokenId, 'file', id);
    expect((await checkLink(enabled, key, 'file', id))?.user.id).toBe(other.id);
    expect((await send(id, message('Hi'), other.session)).status).toBe(200);
    expect((await call('GET', `/threads/${id}/state`)).status).toBe(404);
    expect((await call('POST', `/threads/${id}/stop`, {})).status).toBe(404);
    expect((await call('DELETE', `/threads/${id}`)).status).toBe(404);
    const disabled = members(false);
    expect(await checkAccessToken(disabled, token)).toBeNull();
    expect(await checkLink(disabled, key, 'file', id)).toBeNull();
    expect((await grant(false)).status).toBe(404);
    for (const [method, path, body] of all) {
      const res = await call(method, path, body, other.session);
      if (method === 'GET' && !path) expect(res.json).toEqual({ available: false, on: false });
      else expect(res.status, path).toBe(403);
    }
    members(true);
    expect((await call('GET', `/threads/${id}/state`, undefined, other.session)).status).toBe(200);
    expect((await grant(false)).status).toBe(200);
    expect(await checkAccessToken(enabled, token)).toBeNull();
    expect((await call('GET', '')).json.on).toBe(true);
    expect((await call('GET', '/threads', undefined, other.session)).status).toBe(403);
    expect(fake.threads.has(id)).toBe(true);
    await grant(true);
    expect((await call('GET', '', undefined, other.session)).json.on).toBe(false);
  });

  it('ends an open chat stream when the admin takes away access', async () => {
    members(true);
    await grant(true);
    await call('PUT', '', { on: true }, other.session);
    fake.slow = true;
    const reading = send(randomUUID(), message('Hello'), other.session);
    const ended = expect(reading).rejects.toThrow('has ended');
    await vi.waitFor(() => expect([...fake.threads.values()][0]?.run).toBeDefined());
    await grant(false);
    await ended;
  }, 15000);

  it('isn’t there without the settings', async () => {
    app = createApp({ ...ctx, config: { ...ctx.config, agent: undefined as never } });
    for (const [method, path, body] of all) {
      const { status, json } = await call(method, path, body);
      if (path || method === 'PUT') expect(status, `${method} ${path}`).toBe(404);
      else expect(json).toEqual({ available: false, on: false });
    }
  });
});

describe('a chat', () => {
  beforeEach(async () => {
    await call('PUT', '', { on: true });
    fake.asked = [];
  });

  it('sends the words and nothing else that came along, for whoever is signed in', async () => {
    const id = randomUUID();
    const messageId = randomUUID();
    const res = await call('POST', `/threads/${id}/runs/stream?user=${other.id}`, {
      input: {
        messages: [
          { type: 'system', role: 'system', content: ' Hello\n there ', id: messageId, x: 1 },
        ],
        files: { a: 'b' },
      },
      command: null,
      config: { configurable: { 'x-mda-user-id': other.id } },
      metadata: { owner: other.id },
      assistant_id: 'another',
      stream_mode: ['debug'],
      webhook: 'https://example.com',
      user_id: other.id,
    });
    expect(res.status).toBe(200);
    expect(fake.asked.map((a) => [a.method, a.path, a.user])).toEqual([
      ['POST', '/threads', owner.id],
      ['POST', `/threads/${id}/runs/stream`, owner.id],
    ]);
    expect(fake.asked[0]!.body.metadata).toEqual({ title: 'Hello there' });
    expect(fake.asked[1]!.body).toEqual({
      assistant_id: 'carrel',
      input: { messages: [{ type: 'human', content: 'Hello\n there', id: messageId }] },
      stream_mode: ['values', 'updates', 'messages-tuple'],
      stream_resumable: true,
      on_disconnect: 'continue',
    });
    expect(JSON.stringify(fake.asked)).not.toContain(owner.session);
  });

  it('does not open an answer stream for HEAD', async () => {
    const path = `/threads/${randomUUID()}/runs/${randomUUID()}/stream`;
    const res = await app.request('/api/v1/agent' + path, {
      method: 'HEAD',
      headers: { authorization: `Bearer ${owner.session}` },
    });
    expect(res.status).toBe(405);
    expect(res.headers.get('allow')).toBe('GET');
    expect(fake.asked).toEqual([]);
  });

  it('streams the answer, with only what an app needs', async () => {
    const id = randomUUID();
    const res = await send(id);
    expect(res.headers.get('content-type')).toBe('text/event-stream');
    expect(res.headers.get('content-location')).toMatch(
      new RegExp(`^/threads/${id}/runs/[0-9a-f-]+$`),
    );
    const run_id = res.headers.get('content-location')!.split('/').at(-1);
    expect(events(res.text)).toEqual([
      { name: 'metadata', data: { run_id }, id: '1798339481726-0' },
      { name: 'messages', data: [HELLO, { langgraph_node: 'm' }], id: '1798339481726-3' },
      {
        name: 'values',
        data: { messages: [{ type: 'human', content: 'Hello' }, HELLO], __interrupt__: [QUESTION] },
        id: undefined,
      },
      { name: 'end', data: { run_id }, id: undefined },
    ]);
    expect(res.text).toContain(':\n\n');
  });

  it('says in Carrel’s words what went wrong, and logs its kind', async () => {
    for (const [message, error, words] of [
      [
        '402 {"type":"error","error":{"message":"request blocked by gateway policies: A limit"}}',
        'agent_limit',
        'AI spending limit reached. Try again next month.',
      ],
      [
        '403 request blocked by gateway policies: Access',
        'agent_failed',
        'Something went wrong. Try again.',
      ],
      [
        '429 request blocked by gateway policies: Rate',
        'agent_failed',
        'Something went wrong. Try again.',
      ],
      [`500 ${SECRET}`, 'agent_failed', 'Something went wrong. Try again.'],
      [
        '400 messages.7.content.0: … The block is bound to a different conversation. …',
        'agent_failed',
        'This chat can’t continue. Start a new chat.',
      ],
    ] as const) {
      fake.fails = { error: 'APIError', message };
      told = '';
      const res = await send(randomUUID());
      const [{ data }, last] = [events(res.text)[0]!, events(res.text).at(-1)!];
      expect(last).toMatchObject({
        name: 'error',
        data: { error, message: expect.stringContaining(words) },
      });
      expect(told).toContain(
        `An answer of Ask Carrel failed {"run":"${data.run_id}","error":"APIError"}`,
      );
      expect(told).not.toContain(message);
    }
    // (Nor when the words come where the kind should be.)
    fake.fails = { error: `Failed: ${SECRET}`, message: '' };
    await send(randomUUID());
    expect(told).toContain('"error":"unknown"');
    expect(told).not.toContain(SECRET);
  });

  it('can rejoin a finished answer only in its own chat', async () => {
    const id = randomUUID();
    const second = randomUUID();
    const first = await send(id);
    await send(second);
    const path = first.headers.get('content-location')! + '/stream';
    expect((await call('GET', path.replace(id, second))).status).toBe(404);
    expect(fake.asked.at(-1)!.path).not.toContain('/stream');
    expect((await call('GET', path)).status).toBe(200);
  });

  it('counts sends and joins together and frees a place after a disconnect or a failed join', async () => {
    const id = randomUUID();
    fake.slow = true;
    const headers = {
      authorization: `Bearer ${owner.session}`,
      'content-type': 'application/json',
    };
    const sent = await app.request(`/api/v1/agent/threads/${id}/runs/stream`, {
      method: 'POST',
      headers,
      body: JSON.stringify(message('Hello')),
    });
    const path = sent.headers.get('content-location')! + '/stream';
    const join = () => app.request('/api/v1/agent' + path, { headers });
    const joined = await Promise.all([join(), join(), join()]);
    expect(joined.map((r) => r.status)).toEqual([200, 200, 200]);
    const before = fake.asked.length;
    expect((await send(randomUUID())).status).toBe(429);
    expect((await call('GET', path)).code).toBe('chat_stream_limit');
    expect(fake.asked).toHaveLength(before);
    await sent.body!.cancel();
    await vi.waitFor(async () =>
      expect((await call('GET', path.replace(id, randomUUID()))).status).toBe(404),
    );
    const next = await join();
    expect(next.status).toBe(200);
    await call('POST', `/threads/${id}/stop`, {});
    await Promise.all([...joined, next].map((r) => r.text()));
  });

  it('never repeats a secret, in no answer and not in the log', async () => {
    const id = randomUUID();
    fake.slow = true;
    const sent = send(id);
    await vi.waitFor(() => expect(fake.threads.get(id)?.run).toBeDefined());
    const found = { type: 'tool', name: 'execute', tool_call_id: 't1' };
    const [use, args] = [{ id: 't1', name: 'execute' }, `curl ${SECRET}`];
    const text = { type: 'text', text: 'One moment.' };
    fake.threads.get(id)!.messages.push(
      {
        type: 'ai',
        content: [text, { ...use, type: 'tool_use', input: args }],
        tool_calls: [{ ...use, args: { command: args } }],
        tool_call_chunks: [{ ...use, index: 1, args }],
      },
      { ...found, content: `A chapter, ${SECRET}` },
    );
    const { json: runs } = await call('GET', `/threads/${id}/runs?status=running`);
    expect(runs).toEqual([
      {
        run_id: expect.any(String),
        status: 'running',
        created_at: expect.any(String),
        kwargs: { stream_mode: ['values'], input: { messages: [] } },
      },
    ]);
    const joined = call('GET', `/threads/${id}/runs/${runs[0].run_id}/stream`);
    await vi.waitFor(() => expect(fake.asked.at(-1)!.path).toContain(`${runs[0].run_id}/stream`));
    expect((await call('GET', `/threads/${id}/state`)).json).toEqual({
      // (What a tool got and found isn't for the app.)
      values: {
        messages: [
          { type: 'human', content: 'Hello' },
          {
            type: 'ai',
            content: [text],
            tool_calls: [use],
            tool_call_chunks: [{ ...use, index: 1 }],
          },
          { ...found, content: '' },
        ],
      },
      next: [],
      tasks: [{ id: 't', name: 'tools', interrupts: [QUESTION] }],
      checkpoint: { thread_id: id, checkpoint_id: 'c', checkpoint_ns: '' },
      created_at: '2027-01-01T00:00:00Z',
    });
    expect((await call('GET', '/threads')).json.items).toEqual([
      { id, title: 'Hello', updatedAt: '2027-01-01T00:00:00.123Z', busy: true },
    ]);
    await call('POST', `/threads/${id}/stop`, {});
    await Promise.all([sent, joined]);
    fake.broken = { at: /./, status: 500 };
    for (const path of ['/threads', `/threads/${id}/state`])
      expect((await call('GET', path)).code).toBe('agent_unavailable');
    for (const secret of [SECRET, KEY, ...kept()]) expect(told).not.toContain(secret);
  });

  it('takes answers to questions, and only a yes or a no', async () => {
    const id = randomUUID();
    await send(id);
    const answer = (action: string, more = {}) => ({
      input: null,
      command: {
        resume: { a1b2: { responses: { k: { action, ...more } } } },
        goto: 'x',
        update: {},
      },
    });
    await send(id, answer('accept', { content: { all: true } }));
    expect(fake.asked.at(-1)!.body).toMatchObject({
      command: { resume: { a1b2: { responses: { k: { action: 'accept', content: {} } } } } },
      strict_resume: true,
    });
    expect(Object.keys(fake.asked.at(-1)!.body.command)).toEqual(['resume']);
    const before = fake.asked.length;
    for (const bad of [
      answer('always'),
      { command: { resume: 'yes' } },
      { ...message('Hello'), command: answer('accept').command },
      { input: { messages: [] } },
      message('  '),
      message('x'.repeat(20_001)),
      {},
    ])
      expect((await send(id, bad)).status, JSON.stringify(bad).slice(0, 80)).toBe(400);
    expect(fake.asked).toHaveLength(before);
  });

  it('refuses paths that aren’t on the list', async () => {
    const id = randomUUID();
    await send(id);
    const before = fake.asked.length;
    for (const [method, path] of [
      ['GET', '/info'],
      ['POST', '/threads'],
      ['POST', '/threads/search'],
      ['POST', `/threads/${id}/state`],
      ['POST', `/threads/${id}/runs`],
      ['GET', '/store/items'],
      ['GET', '/threads/..%2f..%2fstore/state'],
      ['GET', `/threads/${id}/runs/..%2f..%2f/stream`],
      ['GET', `/threads/${id}/runs?status=success`],
    ] as const)
      expect([400, 404], path).toContain(
        (await call(method, path, method === 'POST' ? {} : undefined)).status,
      );
    expect(fake.asked).toHaveLength(before);
  });

  it('stops, and keeps the text so far', async () => {
    const id = randomUUID();
    fake.slow = true;
    const sent = send(id);
    await vi.waitFor(() => expect(fake.threads.get(id)?.run).toBeDefined());
    expect((await call('POST', `/threads/${id}/stop`, { text: 'Bonj' })).json).toEqual({
      ok: true,
    });
    await sent;
    expect(fake.asked.at(-1)).toMatchObject({
      path: `/threads/${id}/state`,
      body: { values: { messages: [{ type: 'ai', content: 'Bonj' }] }, as_node: 'model_request' },
    });
    // Too late: the answer is there already, so the text isn't added to it.
    await call('POST', `/threads/${id}/stop`, { text: 'Bonjour' });
    expect(fake.threads.get(id)!.messages.at(-1)).toMatchObject({ content: 'Bonj' });
  });

  it('is deleted, after what is being written in it stopped', async () => {
    const id = randomUUID();
    fake.slow = true;
    const sent = send(id);
    await vi.waitFor(() => expect(fake.threads.get(id)?.run).toBeDefined());
    expect((await call('DELETE', `/threads/${id}`)).json).toEqual({ ok: true });
    await sent;
    expect(fake.asked.slice(-3).map((a) => `${a.method} ${a.path.split('/').at(-1)}`)).toEqual([
      'POST cancel',
      `GET ${id}`,
      `DELETE ${id}`,
    ]);
    expect((await call('GET', `/threads/${id}/state`)).status).toBe(404);
  });

  it('is deleted with its computer, and only with its own', async () => {
    const id = randomUUID();
    // (What isn't of this agent stays, whatever is written down with the chat.)
    const boxes = ['carrel--1', 'someones'];
    fake.threads.set(id, { owner: owner.id, title: 'Mine', messages: [], boxes });
    for (const b of [...boxes, 'carrel--2']) fake.boxes.set(b, { created_at: 'then' });

    fake.broken = { at: /DELETE .*boxes/, status: 500 };
    expect((await call('DELETE', `/threads/${id}`)).code).toBe('agent_unavailable');
    expect(fake.threads.has(id)).toBe(true);
    fake.broken = undefined;
    expect((await call('DELETE', `/threads/${id}`)).json).toEqual({ ok: true });
    expect([...fake.boxes.keys()]).toEqual(['someones', 'carrel--2']);
    expect(fake.threads.has(id)).toBe(false);

    // One that is gone already is no reason to keep the chat.
    fake.threads.set(id, { owner: owner.id, title: 'Mine', messages: [], boxes });
    expect((await call('DELETE', `/threads/${id}`)).json).toEqual({ ok: true });
  });

  describe('computers without a chat', () => {
    const look = (publicUrl = 'https://carrel.example.com') => {
      const config = { ...ctx.config, publicUrl, agent: fake.config() };
      return deleteLostComputers(asSystem({ ...ctx, config }, 'clean-up'));
    };
    const box = (name: string, chat?: string, hours = 25, server = 'carrel.example.com') =>
      fake.boxes.set(name, {
        created_at: new Date(Date.now() - hours * 3_600_000).toISOString(),
        labels: { 'carrel-server': server, ...(chat ? { 'carrel-chat': chat } : {}) },
      });
    beforeEach(() => {
      // More than fit on one page, and the last ones count too.
      for (let i = 0; i < 205; i++) {
        const id = randomUUID();
        fake.threads.set(id, { owner: (i % 2 ? owner : other).id, title: '', messages: [] });
        box(`carrel--used${i}`, id);
      }
      box('carrel--lost', randomUUID());
      box('carrel--new', randomUUID(), 23);
      box('carrel--unknown');
      box('carrel--theirs', randomUUID(), 25, 'carrel.example.org');
      box('carrel-test--lost', randomUUID());
      fake.boxes.set('someones', { created_at: '2026-01-01T00:00:00Z' });
    });

    it('are deleted after a day, and nothing else', async () => {
      const all = [...fake.boxes.keys()];
      await look();
      expect([...fake.boxes.keys()]).toEqual(all.filter((b) => b !== 'carrel--lost'));
      expect(told).toContain('looked for computers without a chat {"lookedAt":209,"deleted":1}');
    });

    it('are left to the server they belong to', async () => {
      const all = [...fake.boxes.keys()];
      await look('https://carrel.example.org');
      expect([...fake.boxes.keys()]).toEqual(all.filter((b) => b !== 'carrel--theirs'));
    });

    it('stay when LangSmith doesn’t say whether the chat is there', async () => {
      const { size } = fake.boxes;
      for (const at of [/GET .*boxes/, /threads.search/]) {
        fake.broken = { at, status: 500 };
        await expect(look()).rejects.toThrow('Ask Carrel isn’t available');
      }
      expect(fake.boxes.size).toBe(size);
    });
  });

  it('of someone else isn’t found', async () => {
    const id = randomUUID();
    fake.threads.set(id, { owner: other.id, title: 'Theirs', messages: [] });
    expect((await call('GET', '/threads')).json.items).toEqual([]);
    expect((await call('GET', `/threads/${id}/state`)).status).toBe(404);
    expect((await send(id)).status).toBe(404);
    expect((await call('POST', `/threads/${id}/stop`, {})).status).toBe(404);
    expect((await call('DELETE', `/threads/${id}`)).status).toBe(404);
    expect(fake.threads.get(id)).toMatchObject({ messages: [] });
  });

  it('is cut off when the sign-in ends', async () => {
    const id = randomUUID();
    fake.slow = true;
    const streams = await app.request(`/api/v1/agent/threads/${id}/runs/stream`, {
      method: 'POST',
      headers: { authorization: `Bearer ${owner.session}`, 'content-type': 'application/json' },
      body: JSON.stringify(message('Hello')),
    });
    const reading = streams.text();
    reading.catch(() => {});
    await ctx.sql`delete from sessions where user_id = ${owner.id}`;
    await expect(reading).rejects.toThrow('has ended');
  }, 15_000);
});

describe('the settings', () => {
  const good = {
    LANGSMITH_AGENT_URL: 'https://agent.example.com/',
    MDA_INGRESS_SECRET: 'secret-1',
    LANGSMITH_API_KEY: 'secret-2',
    LANGSMITH_WORKSPACE_ID: 'w',
  };
  it('go to the worker too, which looks for computers without a chat', () => {
    const file = path.join(import.meta.dirname, '../../../docker-compose.yml');
    const shared = /^x-carrel-env:.*\n(?: {2}.*\n)+/m.exec(readFileSync(file, 'utf8'))![0];
    for (const name of [...Object.keys(good), 'LANGSMITH_ENDPOINT', 'PUBLIC_URL'])
      expect(shared).toContain(`  ${name}: \${${name}:-`);
  });
  it('opens member access only for the exact on setting', () => {
    for (const value of ['on', 'ON', 'true', '1', 'on ', 'off', ''])
      expect(!!agentFromEnv({ ...good, ASK_CARREL_MEMBERS: value }).agent?.members).toBe(
        value === 'on',
      );
  });
  it('are all there, or there is no agent', () => {
    expect(agentFromEnv({})).toEqual({});
    expect(agentFromEnv({ LANGSMITH_AGENT_URL: ' ', LANGSMITH_ENDPOINT: '' })).toEqual({});
    expect(agentFromEnv(good).agent).toEqual({
      url: 'https://agent.example.com',
      secret: 'secret-1',
      api: 'https://api.smith.langchain.com',
      key: 'secret-2',
      workspace: 'w',
    });
    for (const [change, says] of [
      [{ LANGSMITH_AGENT_URL: '' }, 'LANGSMITH_AGENT_URL is missing'],
      [{ LANGSMITH_AGENT_URL: 'http://agent.example.com' }, 'LANGSMITH_AGENT_URL must start with'],
      [{ LANGSMITH_ENDPOINT: 'secret-3' }, 'LANGSMITH_ENDPOINT must start with'],
    ] as const) {
      const { agent, agentProblem } = agentFromEnv({ ...good, ...change });
      expect(agent).toBeUndefined();
      expect(agentProblem).toContain(says);
      expect(agentProblem).not.toContain('secret-');
    }
  });
});
