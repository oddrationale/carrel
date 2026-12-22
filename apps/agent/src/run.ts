/** One run of the librarian: a message in (or an answer to an approval), events out. */
import { AIMessage, AIMessageChunk, HumanMessage, ToolMessage } from '@langchain/core/messages';
import type { BaseMessage } from '@langchain/core/messages';
import { Command, GraphRecursionError } from '@langchain/langgraph';
import { createLibrarian } from './agent.js';
import type { AgentEvent, RunErrorCode, RunRequest } from './protocol.js';
import type { RuntimeProfile } from './profile.js';
import { approvalAction, connectTools, stepLabel, type Toolbox } from './tools.js';

/** Steps of the graph, about two for each round of tool calls: a stop for an agent going in circles. */
const MAX_STEPS = 150;

interface Interrupt {
  id?: string;
  value?: { actionRequests?: { name: string; args: Record<string, unknown> }[] };
}

const textOf = (m: BaseMessage) =>
  typeof m.content === 'string'
    ? m.content
    : m.content.map((b) => (b.type === 'text' ? String(b.text) : '')).join('');

export function explain(e: unknown): { code: RunErrorCode; message: string } {
  if (e instanceof GraphRecursionError)
    return { code: 'too_long', message: 'This took more steps than one answer should.' };
  const status = Number((e as { status?: unknown })?.status);
  const message = (e instanceof Error ? e.message : String(e)).slice(0, 500);
  if (status === 401 || status === 403) return { code: 'bad_key', message };
  if (status === 402) return { code: 'no_credit', message };
  if (status === 429) return { code: 'rate_limited', message };
  if (status === 404 || (status === 400 && /model/i.test(message)))
    return { code: 'model_unavailable', message };
  if (status >= 400) return { code: 'model_error', message };
  return { code: 'failed', message };
}

/** What the provider says a call cost: OpenRouter adds `cost` to the usage it reports. */
function usageOf(m: AIMessage, model: string): AgentEvent | null {
  const raw = (m.response_metadata as { usage?: { cost?: unknown } } | undefined)?.usage;
  const u = m.usage_metadata;
  if (!u && !raw) return null;
  return {
    type: 'usage',
    model,
    inputTokens: u?.input_tokens ?? 0,
    outputTokens: u?.output_tokens ?? 0,
    cachedTokens: u?.input_token_details?.cache_read ?? 0,
    ...(typeof raw?.cost === 'number' ? { costUsd: raw.cost } : {}),
  };
}

export async function* runLibrarian(
  req: RunRequest,
  profile: RuntimeProfile,
  signal: AbortSignal,
): AsyncGenerator<AgentEvent> {
  let box: Toolbox | undefined;
  try {
    box = await connectTools(req.carrel, { canRunScripts: profile.canRunScripts });
    const agent = await createLibrarian(req, profile, box);
    const input = req.resume
      ? new Command({
          resume: {
            [req.resume.id]: {
              decisions: req.resume.approve.map((yes) =>
                yes
                  ? { type: 'approve' }
                  : { type: 'reject', message: 'The user said no to this. Don’t try it again.' },
              ),
            },
          },
        })
      : { messages: [new HumanMessage(req.input ?? '')] };
    const stream = await agent.stream(input as never, {
      configurable: { thread_id: req.threadId },
      streamMode: ['messages', 'updates'],
      recursionLimit: MAX_STEPS,
      signal,
    });

    // In a chat about one book its title says nothing new.
    const here = req.context.book ? ` of ${req.context.book.title}` : null;
    const say = (tool: string, args: Record<string, unknown>, result?: string) => {
      const label = stepLabel(tool, args, result);
      return here && label?.endsWith(here) ? label.slice(0, -here.length) : label;
    };
    const calls = new Map<string, { name: string; args: Record<string, unknown> }>();
    let waiting = false;
    for await (const [mode, data] of stream as AsyncIterable<[string, unknown]>) {
      if (mode === 'messages') {
        const [chunk, meta] = data as [BaseMessage, { langgraph_node?: string }];
        // Only the agent's own words: not tool results, and not the summary of an old conversation.
        if (!AIMessageChunk.isInstance(chunk) || meta.langgraph_node !== 'model_request') continue;
        const delta = textOf(chunk);
        if (delta) yield { type: 'text', id: chunk.id ?? 'reply', delta };
        continue;
      }
      for (const [node, update] of Object.entries((data ?? {}) as Record<string, unknown>)) {
        if (node === '__interrupt__') {
          for (const i of update as Interrupt[]) {
            const actions = i.value?.actionRequests ?? [];
            if (!i.id || !actions.length) continue;
            waiting = true;
            yield {
              type: 'approval',
              id: i.id,
              actions: actions.map((a) => approvalAction(a.name, a.args)),
            };
          }
          continue;
        }
        const messages = (update as { messages?: unknown } | null)?.messages;
        for (const m of (Array.isArray(messages) ? messages : []) as BaseMessage[]) {
          if (node === 'model_request' && AIMessage.isInstance(m)) {
            const usage = usageOf(m, req.model);
            if (usage) yield usage;
            for (const c of m.tool_calls ?? []) {
              if (!c.id) continue;
              calls.set(c.id, { name: c.name, args: c.args });
              const label = say(c.name, c.args);
              if (label) yield { type: 'step', id: c.id, tool: c.name, label, status: 'running' };
            }
          } else if (node === 'tools' && ToolMessage.isInstance(m)) {
            const c = calls.get(m.tool_call_id) ?? { name: m.name ?? '', args: {} };
            const failed = m.status === 'error';
            const label = say(c.name, c.args, failed ? undefined : textOf(m));
            if (label)
              yield {
                type: 'step',
                id: m.tool_call_id,
                tool: c.name,
                label,
                status: failed ? 'failed' : 'done',
              };
          }
        }
      }
    }
    yield { type: 'done', reason: signal.aborted ? 'stopped' : waiting ? 'approval' : 'finished' };
  } catch (e) {
    if (signal.aborted) yield { type: 'done', reason: 'stopped' };
    else {
      yield { type: 'error', ...explain(e) };
      yield { type: 'done', reason: 'error' };
    }
  } finally {
    await box?.close().catch(() => {});
  }
}
