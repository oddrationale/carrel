import { createHmac, randomUUID } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { inspect } from 'node:util';
import { AIMessage } from '@langchain/core/messages';
import { fakeModel } from '@langchain/core/testing';
import { Sandbox } from 'langsmith/sandbox';
import { defineDeepAgent } from 'managed-deepagents';
import { compileManagedAgent } from 'managed-deepagents/runtime';
import { afterEach, beforeEach, expect, it, vi } from 'vite-plus/test';

const KEY = 'fake-audio-key';
const CARREL_ONLY = { access_control: { allow_list: ['carrel.example.com:443'] } };

beforeEach(() => {
  vi.resetModules();
  vi.stubEnv('AGENT_IMAGE_ID', 'image');
  vi.stubEnv('CARREL_URL', 'https://carrel.example.com');
  vi.stubEnv('MDA_INGRESS_SECRET', 'fake-secret');
  vi.stubEnv('LANGSMITH_API_KEY', 'fake-langsmith-key');
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/**
 * One run of a chat on LangSmith's own runtime, with only its server made up: `refuses` says which settings that
 * doesn't take. These parts of the runtime aren't public, but they are what keeps the key out of an error.
 */
async function start(refuses: (body: any, method: string) => boolean = () => false) {
  const runtime = realpathSync(
    new URL('../node_modules/managed-deepagents/dist/runtime', import.meta.url),
  );
  const { LazyManagedSandboxBackend } = await import(`${runtime}/backend.js`);
  const { SandboxResolution, withSandboxRuntime } = await import(`${runtime}/sandbox-resolve.js`);
  const { sandbox } = await import('../sandbox/index');
  const { openAudio } = await import('../audio');
  const sent: { method: string; body: any }[] = [];
  vi.stubGlobal('fetch', async (_: unknown, init: RequestInit) => {
    const method = init.method!;
    const body = JSON.parse(init.body as string);
    sent.push({ method, body });
    // (As LangSmith says it: with what it was sent)
    const detail = [
      { loc: ['body', 'proxy_config'], msg: 'Not so', type: 'value_error', input: body },
    ];
    return refuses(body, method)
      ? Response.json({ detail }, { status: 422 })
      : Response.json({ id: 'box', name: 'box', status: 'ready', dataplane_url: 'https://box' });
  });
  const commands: string[] = [];
  vi.spyOn(Sandbox.prototype, 'run').mockImplementation(async (command: string) => {
    commands.push(command);
    return { stdout: 'done', stderr: '', exit_code: 0 } as never;
  });
  const said: string[] = [];
  for (const how of ['log', 'info', 'warn', 'error'] as const)
    vi.spyOn(console, how).mockImplementation((...a) => void said.push(inspect(a, { depth: 9 })));
  const chat = randomUUID();
  const run = { thread: { id: chat } };
  const computer = LazyManagedSandboxBackend.create({
    sandbox,
    resolution: new SandboxResolution(sandbox),
    runConfig: { configurable: { thread_id: chat } },
  });
  const inRun = <T>(f: () => Promise<T>): Promise<T> => withSandboxRuntime(run, f);
  return {
    chat,
    sent,
    commands,
    said,
    /** As the middleware does it for each command of the agent */
    execute: (command: string) =>
      inRun(async () => {
        await openAudio(computer, chat);
        return computer.execute(command);
      }),
  };
}

it('gives each chat a computer that says whose it is, and reaches only the Carrel server', async () => {
  for (const key of ['', 'off']) {
    vi.resetModules();
    vi.stubEnv('CARREL_AUDIO_KEY', key);
    const { hasAudio } = await import('../audio');
    expect(hasAudio).toBe(false);
    const { sandbox } = await import('../sandbox/index');
    expect(sandbox.resolve?.({ thread: { id: 'chat' } } as never)?.options).toEqual({
      snapshotId: 'image',
      labels: { 'carrel-server': 'carrel.example.com', 'carrel-chat': 'chat' },
      proxyConfig: CARREL_ONLY,
    });
  }
});

it('lets paid audio through only when Carrel says so', async () => {
  vi.stubEnv('CARREL_AUDIO_KEY', KEY);
  const { chat, execute, sent, commands } = await start();
  expect(await execute('one')).toMatchObject({ output: 'done' });
  await Promise.all([execute('two'), execute('three')]);
  expect(commands).toEqual(['true', 'one', 'two', 'three']);
  expect(sent.map((x) => x.method)).toEqual(['POST', 'PATCH']);
  // It is made without the key.
  expect(sent[0]!.body.proxy_config).toEqual(CARREL_ONLY);
  const proof = createHmac('sha256', 'fake-secret').update(`audio ${chat}`).digest('hex');
  // (A rule that puts a header on by itself would go past Carrel.)
  expect(sent[1]!.body.proxy_config).toEqual({
    access_control: { allow_list: ['carrel.example.com:443', 'openrouter.ai:443'] },
    callbacks: [
      {
        match_hosts: ['openrouter.ai'],
        url: 'https://carrel.example.com/agent/audio',
        full_request: true,
        ttl_seconds: 60,
        request_headers: [
          { name: 'x-carrel-chat', type: 'plaintext', value: chat },
          // As services/paid-audio.ts in the server works it out
          { name: 'x-carrel-proof', type: 'opaque', value: proof },
          { name: 'x-carrel-audio-key', type: 'opaque', value: KEY },
        ],
      },
    ],
  });
});

it('no error has the key when LangSmith doesn’t make the computer', async () => {
  vi.stubEnv('CARREL_AUDIO_KEY', KEY);
  const { execute, said } = await start((_, method) => method === 'POST');
  const error = await execute('one').catch((e: unknown) => e);
  expect(error).toBeInstanceOf(Error);
  const all = `${inspect(error, { depth: 9, showHidden: true })}${said.join()}`;
  expect(all).toContain('carrel.example.com');
  expect(all).not.toMatch(/fake-audio-key|x-carrel-proof/);
});

it('the chat goes on without paid audio when LangSmith doesn’t take the settings for it', async () => {
  vi.stubEnv('CARREL_AUDIO_KEY', KEY);
  const { execute, sent, commands, said } = await start((b) => !!b.proxy_config.callbacks);
  expect(await execute('one')).toMatchObject({ output: 'done' });
  expect(commands).toEqual(['one']);
  expect(sent.at(-1)!.body.proxy_config).toEqual(CARREL_ONLY);
  expect(said.join()).toContain('goes on without paid audio');
  expect(said.join()).not.toMatch(/fake-audio-key|x-carrel-proof/);
});

it('does so in the agent itself, before its first command', async () => {
  vi.stubEnv('CARREL_AUDIO_KEY', KEY);
  const { chat, sent, commands } = await start();
  const { sandbox } = await import('../sandbox/index');
  const { paidAudio } = await import('../audio');
  const model = fakeModel()
    .respondWithTools([{ name: 'execute', args: { command: 'one' }, id: 'a' }])
    .respond(new AIMessage('Done.'));
  const agent = defineDeepAgent({ name: 'try', model, middleware: [paidAudio] });
  // (By `context` the runtime knows a run.)
  const config = { configurable: { thread_id: chat }, context: {} };
  const graph = await compileManagedAgent(agent, config, { sandbox });
  await graph.invoke({ messages: [{ role: 'user', content: 'Hello' }] }, config);
  expect(commands).toEqual(['true', 'one']);
  expect(sent.map((x) => !!x.body.proxy_config.callbacks)).toEqual([false, true]);
});
