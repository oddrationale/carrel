/** What every MCP tool gets: the services, who is calling, and helpers to register tools. */
import type {
  CallToolResult,
  McpServer,
  ServerContext,
  ToolAnnotations,
} from '@modelcontextprotocol/server';
import {
  declaresTasksExtension,
  type TasksExtension,
} from '@modelcontextprotocol/server/ext/tasks';
import type { z } from 'zod';
import type { Provenance } from '@carrel/shared';
import type { Ctx } from '../services/context.js';
import { recordActivity, type TokenIdentity } from '../services/tokens.js';
import { HttpError } from '../lib/http.js';
import { log } from '../lib/log.js';

export interface ToolEnv {
  ctx: Ctx;
  who: TokenIdentity;
  /** The agent, e.g. "Claude Code"; the token's name when the app didn't say */
  agent: string;
  server: McpServer;
  tasks: TasksExtension;
}

export const text = (s: string): CallToolResult => ({ content: [{ type: 'text', text: s }] });
const failed = (s: string): CallToolResult => ({ ...text(s), isError: true });

interface ToolSpec<I extends z.ZodObject> {
  title: string;
  description: string;
  input: I;
  annotations?: ToolAnnotations;
}
type Handler<I extends z.ZodObject> = (
  args: z.output<I>,
  sctx: ServerContext,
) => Promise<string | CallToolResult>;

function register<I extends z.ZodObject>(
  env: ToolEnv,
  name: string,
  spec: ToolSpec<I>,
  annotations: ToolAnnotations,
  handler: Handler<I>,
) {
  env.server.registerTool(
    name,
    {
      title: spec.title,
      description: spec.description,
      inputSchema: spec.input,
      annotations: { ...annotations, openWorldHint: false, ...spec.annotations },
    },
    // The SDK types callbacks by the schema's inferred output, which TypeScript can't follow through a generic.
    (async (args: z.output<I>, sctx: ServerContext) => {
      try {
        const out = await handler(args, sctx);
        return typeof out === 'string' ? text(out) : out;
      } catch (e) {
        if (e instanceof HttpError) return failed(e.message);
        if ((e as { code?: string }).code === '22P02') return failed('That id isn’t valid.');
        log.error('mcp tool failed', {
          tool: name,
          error: e instanceof Error ? (e.stack ?? e.message) : String(e),
        });
        return failed('Something went wrong on the Carrel server.');
      }
    }) as never,
  );
}

/** A tool that only looks things up. */
export const readTool = <I extends z.ZodObject>(
  env: ToolEnv,
  name: string,
  spec: ToolSpec<I>,
  handler: Handler<I>,
) => register(env, name, spec, { readOnlyHint: true }, handler);

/** A tool that changes the library: only exists for read-and-write tokens. */
export function writeTool<I extends z.ZodObject>(
  env: ToolEnv,
  name: string,
  spec: ToolSpec<I>,
  handler: Handler<I>,
) {
  if (env.who.scope !== 'write') return;
  register(env, name, spec, { readOnlyHint: false, destructiveHint: false }, handler);
}

/** Keep a line about what a tool changed (Settings, Connections, Recent activity). */
export async function noteChange(env: ToolEnv, tool: string, summary: string, bookId?: string) {
  await recordActivity(env.ctx, env.who, { tool, summary, bookId, client: env.agent }).catch((e) =>
    log.warn('could not record token activity', { tool, error: String(e) }),
  );
}

export interface ProvenanceArgs {
  model?: string | undefined;
  service?: string | undefined;
  provider?: string | undefined;
  voice?: string | undefined;
  voice_name?: string | undefined;
  cost_usd?: number | undefined;
  note?: string | undefined;
}

export function provenanceFrom(env: ToolEnv, a: ProvenanceArgs): Provenance {
  const p: Provenance = { madeBy: 'librarian', agent: env.agent };
  // The librarian's own model is known; what a model says about itself is often wrong.
  const model = env.who.librarian && !a.service ? env.who.librarian.model : a.model;
  if (model) p.model = model;
  if (a.service) p.service = a.service;
  if (a.provider) p.provider = a.provider;
  if (a.voice) p.voice = a.voice;
  if (a.voice_name) p.voiceName = a.voice_name;
  if (a.cost_usd !== undefined) p.costUsd = a.cost_usd;
  if (a.note) p.note = a.note;
  return p;
}

/**
 * Answer with a task when the client understands tasks, else with the job's id to poll with
 * `job_status`. `workId` is a job or backup the caller just started.
 */
export async function startedWork(
  env: ToolEnv,
  sctx: ServerContext,
  workId: string,
  label: string,
): Promise<CallToolResult> {
  if (declaresTasksExtension(sctx)) return env.tasks.create(sctx, { context: { workId } });
  return text(
    `${label}. This runs in the background on the Carrel server.\njob_id: ${workId}\n` +
      'Call job_status with this id every 5 to 10 seconds until it says it’s finished.',
  );
}
