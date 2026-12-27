/**
 * What an app gets to see of LangSmith's answers about a chat: only what is named here. The rest is LangSmith's own
 * bookkeeping, which can hold the secret that Carrel sends along (own-agent.ts).
 */
import type { ChatRun, ChatState } from '@carrel/shared';

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json => !!v && typeof v === 'object' && !Array.isArray(v);
const list = (v: unknown) => (Array.isArray(v) ? v.filter(isObject) : []);

const pick = (from: unknown, ...names: string[]): Json =>
  isObject(from) ? Object.fromEntries(names.filter((n) => n in from).map((n) => [n, from[n]])) : {};

const message = (m: unknown) => ({
  ...pick(m, 'id', 'type', 'name', 'tool_call_id', 'status'),
  ...(isObject(m) && {
    content: words(m),
    // (Only which tool: a command can have links to files in it.)
    ...(m.tool_calls ? { tool_calls: list(m.tool_calls).map((c) => pick(c, 'id', 'name')) } : {}),
    ...(m.tool_call_chunks
      ? { tool_call_chunks: list(m.tool_call_chunks).map((c) => pick(c, 'id', 'name', 'index')) }
      : {}),
  }),
});
/**
 * Only what is written for people. What a tool gets and finds is for the model: it may be whole chapters and pictures,
 * and no app shows it.
 */
const words = ({ type, content }: Json) => {
  if (type === 'tool') return '';
  return Array.isArray(content) ? list(content).filter((c) => c.type === 'text') : content;
};
const question = (q: unknown) => pick(q, 'id', 'value');

export function seenState(state: unknown): ChatState {
  const s = isObject(state) ? state : {};
  return {
    values: { messages: list(isObject(s.values) ? s.values.messages : []).map(message) },
    next: Array.isArray(s.next) ? s.next.map(String) : [],
    tasks: list(s.tasks).map((t) => ({
      ...pick(t, 'id', 'name'),
      // (What had its answer stays listed while another one waits.)
      interrupts: t.result ? [] : list(t.interrupts).map(question),
    })),
    checkpoint: pick(s.checkpoint, 'thread_id', 'checkpoint_id', 'checkpoint_ns'),
    created_at: typeof s.created_at === 'string' ? s.created_at : null,
  } as ChatState;
}

export const seenRuns = (runs: unknown): ChatRun[] =>
  list(runs).map((r) => {
    const { kwargs } = r;
    const input = isObject(kwargs) && isObject(kwargs.input) ? kwargs.input : {};
    return {
      ...pick(r, 'run_id', 'created_at', 'status'),
      kwargs: {
        ...pick(kwargs, 'stream_mode'),
        input: { messages: list(input.messages).map(message) },
      },
    } as ChatRun;
  });

const LIMIT =
  'The spending limit is reached. Raise it at LangSmith, or wait until the limit starts again.';

/** One event of an answer, by its name. What isn't named here doesn't go on. */
const EVENTS: Record<string, (data: unknown) => unknown> = {
  metadata: (d) => pick(d, 'run_id'),
  end: (d) => pick(d, 'run_id'),
  values: (d) =>
    isObject(d) && {
      ...(d.messages ? { messages: list(d.messages).map(message) } : {}),
      ...(d.__interrupt__ ? { __interrupt__: list(d.__interrupt__).map(question) } : {}),
    },
  updates: (d) =>
    isObject(d) && d.__interrupt__ && { __interrupt__: list(d.__interrupt__).map(question) },
  messages: (d) =>
    Array.isArray(d) && [message(d[0]), pick(d[1], 'langgraph_node', 'langgraph_checkpoint_ns')],
  // (What happened there is LangSmith's or Anthropic's own text. The app shows these words.)
  error: (d) =>
    isObject(d) && /blocked by gateway policies/.test(String(d.message))
      ? { error: 'agent_limit', message: LIMIT }
      : { error: 'agent_failed', message: 'Something went wrong. Try again.' },
};

function seenEvent(text: string): string {
  const field = (name: string) =>
    text
      .split(/\r?\n/)
      .filter((l) => l.startsWith(`${name}:`))
      .map((l) => l.slice(name.length + 1).trimStart());
  const [event = ''] = field('event');
  const [id] = field('id');
  // (A comment keeps the connection open while nothing happens.)
  if (!event) return text.startsWith(':') ? ':\n\n' : '';
  if (!Object.hasOwn(EVENTS, event)) return '';
  let seen: unknown;
  try {
    seen = EVENTS[event]!(JSON.parse(field('data').join('\n') || 'null'));
  } catch {
    // (Its text would be in the error, and so in the log.)
  }
  if (!seen) return '';
  return `event: ${event}\ndata: ${JSON.stringify(seen)}\n${id ? `id: ${id}\n` : ''}\n`;
}

/** The events of an answer as they come. */
export function seenEvents(body: ReadableStream<Uint8Array>): ReadableStream<Uint8Array> {
  const from = new TextDecoder();
  const to = new TextEncoder();
  let rest = '';
  return body.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(bytes, out) {
        const events = (rest + from.decode(bytes, { stream: true })).split(/\r?\n\r?\n/);
        rest = events.pop()!;
        const text = events.map(seenEvent).join('');
        if (text) out.enqueue(to.encode(text));
      },
    }),
  );
}
