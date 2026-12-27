import { createHash, randomUUID } from 'node:crypto';
import { Command, interrupt, MemorySaver } from '@langchain/langgraph';
import { createDeepAgent } from 'deepagents';
import { tool } from 'langchain';
import { afterEach, beforeEach, expect, it, vi } from 'vite-plus/test';
import { middleware, model } from '../agent';

type Block = {
  type: string;
  text?: string;
  signature?: string;
  id?: string;
  name?: string;
  input?: object;
};
type Request = {
  system: unknown;
  tools: unknown;
  messages: { role: string; content: string | Block[] }[];
};

const person = randomUUID();
/** What each request to Anthropic came to: refused, or the reasoning it still had */
let asked: (string[] | 'refused')[];
/** What Claude does next */
let next: Block[][];
let refuses: string | undefined;

/** As Anthropic checks it: a signature is for just this content before it, and this reasoning before that. */
function signed({ system, tools, messages }: Request) {
  const before: unknown[] = [system, tools];
  let last = '';
  const sign = () =>
    createHash('sha256')
      .update(JSON.stringify([before, last], (k, v) => (k === 'cache_control' ? undefined : v)))
      .digest('hex')
      .slice(0, 8);
  const had: string[] = [];
  for (const { role, content } of messages)
    for (const block of typeof content === 'string' ? says(content) : content)
      if (block.type !== 'thinking') before.push([role, block]);
      else if (block.signature !== sign()) return {};
      else had.push((last = block.signature!));
  return { had, signature: sign() };
}

beforeEach(() => {
  asked = [];
  next = [];
  refuses = undefined;
  vi.stubGlobal('fetch', async (_: string, init: { body: string; headers: Headers }) => {
    expect(init.headers.get('X-Gateway-Carrel-Person')).toBe(person);
    const { had, signature } = signed(JSON.parse(init.body) as Request);
    asked.push(had && !refuses ? had : 'refused');
    if (!had || refuses) {
      const message =
        refuses ??
        'messages.1.content.0: Invalid `signature` in `thinking` block. The block is bound to a different conversation. Remove the block, or …';
      const error = { type: 'invalid_request_error', message };
      return Response.json({ type: 'error', error }, { status: 400 });
    }
    const content = [{ type: 'thinking', thinking: '', signature }, ...next.shift()!];
    const usage = { input_tokens: 1, output_tokens: 1 };
    const id = randomUUID();
    const message = { id, type: 'message', role: 'assistant', model: 'claude-opus-5-6' };
    const events = [
      { type: 'message_start', message: { ...message, content: [], stop_reason: null, usage } },
      ...content.flatMap((block, index) => [
        { type: 'content_block_start', index, content_block: block },
        { type: 'content_block_stop', index },
      ]),
      { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage },
      { type: 'message_stop' },
    ];
    return new Response(
      events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join(''),
      { headers: { 'content-type': 'text/event-stream' } },
    );
  });
});
afterEach(() => vi.unstubAllGlobals());

const says = (text: string): Block[] => [{ type: 'text', text }];
const calls = (name: string): Block[] => [{ type: 'tool_use', id: `use_${name}`, name, input: {} }];
const named = (name: string, does: () => string) =>
  tool(does, { name, description: name, schema: { type: 'object', properties: {} } });
const read = named('read_text', () => 'A chapter.');
const remove = named('delete_for_good', () => `They said ${interrupt('Delete it?')}.`);

const READ_ONLY = { tools: [read], systemPrompt: 'Be kind.' };
const FULL_ACCESS = { ...READ_ONLY, tools: [read, remove] };

/** One chat, with an agent that can be another one each time */
function chat() {
  const checkpointer = new MemorySaver();
  return async (its: typeof READ_ONLY, what: string | Command) => {
    const agent = createDeepAgent({ model, middleware, checkpointer, ...its });
    const config = {
      configurable: { thread_id: 'chat', langgraph_auth_user: { mda_user_id: person } },
      streamMode: ['messages', 'values'],
    };
    const input = typeof what === 'string' ? { messages: [{ role: 'user', content: what }] } : what;
    let last: any;
    const events: AsyncIterable<any> = await agent.stream(input as never, config as never);
    for await (const [mode, state] of events) if (mode === 'values') last = state;
    return last.__interrupt__ ? 'asks' : last.messages.at(-1).text;
  };
}

for (const [what, changed] of [
  ['Full access is turned on', FULL_ACCESS],
  ['the instructions change', { ...READ_ONLY, systemPrompt: 'Be brief.' }],
] as const)
  it(`goes on with a chat after ${what}`, async () => {
    const say = chat();
    next = [calls('read_text'), says('One.'), says('Two.'), calls('read_text'), says('Three.')];
    next.push(says('Four.'));
    expect(await say(READ_ONLY, 'Read')).toBe('One.');
    expect(await say(READ_ONLY, 'And?')).toBe('Two.');
    // As long as nothing changes, all reasoning is sent back.
    expect(asked.map((a) => a.length)).toEqual([0, 1, 2]);

    asked = [];
    expect(await say(changed, 'Go on')).toBe('Three.');
    expect(await say(changed, 'And now?')).toBe('Four.');
    // Refused just once. The new reasoning is sent back again, and the old isn't.
    expect(asked.map((a) => (a === 'refused' ? a : a.length))).toEqual(['refused', 0, 1, 2]);
  });

it('goes on after a yes to a question, when access and the agent changed while it waited', async () => {
  const say = chat();
  next = [says('Hello.'), calls('delete_for_good'), says('Deleted.')];
  await say(FULL_ACCESS, 'Hello');
  expect(await say(FULL_ACCESS, 'Delete it')).toBe('asks');
  asked = [];
  const changed = { tools: [remove], systemPrompt: 'Be brief.' };
  expect(await say(changed, new Command({ resume: 'yes' }))).toBe('Deleted.');
  expect(asked).toEqual(['refused', []]);
});

it('goes on when Full access is turned on and off again', async () => {
  const say = chat();
  for (const [i, its] of [READ_ONLY, FULL_ACCESS, READ_ONLY, FULL_ACCESS].entries()) {
    next = [says(`${i}`)];
    expect(await say(its, 'Go on')).toBe(`${i}`);
  }
});

it('leaves out an answer that was cut off while thinking', async () => {
  const say = chat();
  next = [[], says('Two.')];
  await say(READ_ONLY, 'Read');
  expect(await say(FULL_ACCESS, 'Go on')).toBe('Two.');
});

it('asks once when Anthropic refuses for another reason', async () => {
  refuses = 'max_tokens: too large';
  await expect(chat()(READ_ONLY, 'Read')).rejects.toThrow('too large');
  expect(asked).toHaveLength(1);
});

it('logs only the registered tool name when traces are off', async () => {
  vi.stubEnv('LANGSMITH_TRACING', 'false');
  const info = vi.spyOn(console, 'info').mockImplementation(() => {});
  try {
    next = [calls('read_text'), says('One.')];
    expect(await chat()(READ_ONLY, 'Read')).toBe('One.');
    expect(info.mock.calls).toEqual([['Ask Carrel tool', 'read_text']]);
  } finally {
    info.mockRestore();
    vi.unstubAllEnvs();
  }
});
