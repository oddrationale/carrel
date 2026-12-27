import { readFileSync } from 'node:fs';
import { createDeepAgent } from 'deepagents';
import { afterEach, expect, it, vi } from 'vite-plus/test';
import { middleware, model } from '../agent';

afterEach(() => vi.unstubAllGlobals());

it('asks Claude through the Gateway, and has the instructions and the chat kept for an hour', async () => {
  const sent: { url: string; body: string }[] = [];
  vi.stubGlobal('fetch', async (url: string | URL, init: { body: string }) => {
    sent.push({ url: String(url), body: init.body });
    return Response.json({
      id: 'msg_1',
      type: 'message',
      role: 'assistant',
      model: 'claude-opus-5-6',
      content: [{ type: 'text', text: 'Hello.' }],
      stop_reason: 'end_turn',
      usage: { input_tokens: 1, output_tokens: 1 },
    });
  });

  const agent = createDeepAgent({ model, middleware, systemPrompt: 'Be kind.' });
  await agent.invoke({ messages: [{ role: 'user', content: 'Hello' }] });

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

it('has short instructions: the agent writes the way they are written', () => {
  const text = readFileSync(new URL('../instructions.md', import.meta.url), 'utf8');
  expect(text.split(/\s+/).length).toBeLessThan(800);
});
