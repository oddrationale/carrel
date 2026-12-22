/** Carrel's side of the agent service (apps/agent): one address, one key both sides derive. */
import { serviceKey, type AgentEvent, type RunRequest } from '@carrel/agent/protocol';
import type { Ctx } from '../context.js';

export class AgentUnreachable extends Error {}

async function call(ctx: Ctx, path: string, init: RequestInit = {}): Promise<Response> {
  if (!ctx.config.agentUrl) throw new AgentUnreachable('AGENT_URL isn’t set');
  let res: Response;
  try {
    res = await fetch(ctx.config.agentUrl + path, {
      ...init,
      headers: {
        authorization: `Bearer ${serviceKey(ctx.config.sessionSecret)}`,
        'content-type': 'application/json',
      },
    });
  } catch (e) {
    if (init.signal?.aborted) throw e;
    throw new AgentUnreachable(String(e));
  }
  if (!res.ok)
    throw new AgentUnreachable(`HTTP ${res.status}: ${(await res.text()).slice(0, 300)}`);
  return res;
}

/** The events of one run, one JSON object per line. */
export async function* runAgent(
  ctx: Ctx,
  req: RunRequest,
  signal: AbortSignal,
): AsyncGenerator<AgentEvent> {
  const res = await call(ctx, '/runs', { method: 'POST', body: JSON.stringify(req), signal });
  const decoder = new TextDecoder();
  let rest = '';
  for await (const chunk of res.body!) {
    rest += decoder.decode(chunk, { stream: true });
    const lines = rest.split('\n');
    rest = lines.pop()!;
    for (const line of lines) if (line.trim()) yield JSON.parse(line) as AgentEvent;
  }
}

export const deleteThread = (ctx: Ctx, id: string) =>
  call(ctx, `/threads/${id}`, { method: 'DELETE', signal: AbortSignal.timeout(10_000) });

export async function getMemory(ctx: Ctx, userId: string): Promise<string> {
  const res = await call(ctx, `/memory/${userId}`, { signal: AbortSignal.timeout(10_000) });
  return ((await res.json()) as { text: string }).text;
}

export const clearMemory = (ctx: Ctx, userId: string) =>
  call(ctx, `/memory/${userId}`, { method: 'DELETE', signal: AbortSignal.timeout(10_000) });
