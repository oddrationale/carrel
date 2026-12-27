import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createDeepAgent, createSummarizationMiddleware, StateBackend } from 'deepagents';
import { afterEach, expect, it, vi } from 'vite-plus/test';
import { middleware, model } from '../agent';

afterEach(() => vi.unstubAllGlobals());

function reply(task = false) {
  return Response.json({
    id: 'msg_1',
    type: 'message',
    role: 'assistant',
    model: 'claude-opus-5-6',
    content: task
      ? [
          {
            type: 'tool_use',
            id: 'use_task',
            name: 'task',
            input: { description: 'Read this', subagent_type: 'general-purpose' },
          },
        ]
      : [{ type: 'text', text: 'Hello.' }],
    stop_reason: task ? 'tool_use' : 'end_turn',
    usage: { input_tokens: 1, output_tokens: 1 },
  });
}

it('asks Claude through the Gateway, and has the instructions and the chat kept for an hour', async () => {
  const sent: { url: string; body: string }[] = [];
  vi.stubGlobal('fetch', async (url: string | URL, init: { body: string }) => {
    sent.push({ url: String(url), body: init.body });
    return reply();
  });

  const agent = createDeepAgent({ model, middleware, systemPrompt: 'Be kind.' });
  await agent.invoke({ messages: [{ role: 'user', content: 'Hello' }] }, asPerson(randomUUID()));

  expect(sent.map((r) => r.url)).toEqual([
    'https://gateway.smith.langchain.com/anthropic/v1/messages',
  ]);
  const body = JSON.parse(sent[0]!.body);
  const hour = { type: 'ephemeral', ttl: '1h' };
  expect(body.system.at(-1).cache_control).toEqual(hour);
  expect(body.cache_control).toEqual(hour);
  // Anthropic refuses an hour after five minutes, which is what a mark without a time means.
  expect(sent[0]!.body.match(/"cache_control":\{[^}]*\}/g)).toEqual(
    Array(2).fill(`"cache_control":${JSON.stringify(hour)}`),
  );
});

const asPerson = (id: string) => ({ configurable: { langgraph_auth_user: { mda_user_id: id } } });

it('keeps concurrent chats on separate budgets', async () => {
  const seen = new Map<string, string | null>();
  vi.stubGlobal('fetch', async (_: string, init: { body: string; headers: Headers }) => {
    const { messages } = JSON.parse(init.body);
    seen.set(messages.at(-1).content, init.headers.get('X-Gateway-Carrel-Person'));
    return reply();
  });
  const agent = createDeepAgent({ model, middleware });
  const people = [randomUUID(), randomUUID()];
  await Promise.all(
    people.map((id, i) =>
      agent.invoke({ messages: [{ role: 'user', content: String(i) }] }, asPerson(id)),
    ),
  );
  expect(seen).toEqual(new Map(people.map((id, i) => [String(i), id])));
});

it('charges summaries and delegated work to the same person', async () => {
  const person = randomUUID();
  const seen: (string | null)[] = [];
  vi.stubGlobal('fetch', async (_: string, init: { headers: Headers }) => {
    seen.push(init.headers.get('X-Gateway-Carrel-Person'));
    // Summary, main agent, general-purpose subagent, final answer.
    return reply(seen.length === 2);
  });
  const summarize = createSummarizationMiddleware({
    backend: new StateBackend(),
    trigger: { type: 'messages', value: 6 },
    keep: { type: 'messages', value: 1 },
  });
  const agent = createDeepAgent({ model, middleware: [...middleware, summarize] });
  const messages = Array.from({ length: 7 }, (_, i) => ({
    role: i % 2 ? 'assistant' : 'user',
    content: String(i),
  }));
  await agent.invoke({ messages }, asPerson(person));
  expect(seen).toEqual([person, person, person, person]);
});

it('makes no request without a person from backend auth', async () => {
  const send = vi.fn();
  vi.stubGlobal('fetch', send);
  const agent = createDeepAgent({ model, middleware });
  for (const config of [{}, asPerson('unknown'), { configurable: { mda_user_id: randomUUID() } }]) {
    await expect(
      agent.invoke({ messages: [{ role: 'user', content: 'Hello' }] }, config),
    ).rejects.toThrow(/Missing chat user/);
  }
  expect(send).not.toHaveBeenCalled();
});

it('has short instructions: the agent writes the way they are written', () => {
  const text = readFileSync(new URL('../instructions.md', import.meta.url), 'utf8');
  expect(text.split(/\s+/).length).toBeLessThan(800);
});
