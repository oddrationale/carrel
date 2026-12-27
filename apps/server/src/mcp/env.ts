/** What every MCP tool gets: the services, who is calling, and helpers to register tools. */
import {
  inputRequired,
  isInputRequiredResult,
  type CallToolResult,
  type InputRequiredResult,
  type McpServer,
  type ServerContext,
  type ToolAnnotations,
} from '@modelcontextprotocol/server';
import {
  declaresTasksExtension,
  type TasksExtension,
} from '@modelcontextprotocol/server/ext/tasks';
import { z } from 'zod';
import type { Provenance } from '@carrel/shared';
import type { PersonCtx } from '../services/context.js';
import { OWNER_WRITE, READ, WRITE, type Needs } from '../api/needs.js';
import { recordActivity, type TokenIdentity } from '../services/tokens.js';
import { badRequest, HttpError } from '../lib/http.js';
import { log } from '../lib/log.js';
import { plain } from './format.js';
import { withShortIds, withWholeIds, type TakesIds } from './ids.js';

export interface ToolEnv {
  /** Works for the person whose token it is */
  ctx: PersonCtx;
  who: TokenIdentity;
  /** The agent, e.g. "Claude Code"; the token's name when the app didn't say */
  agent: string;
  server: McpServer;
  tasks: TasksExtension;
  /** Carrel's own agent, and it has a key for paid audio (paid-audio.ts) */
  paidAudio?: boolean;
}

/** The answer that is a question for the user (`mustAgree` in agree.ts). `mark` is what a yes to just this is sent as. */
export class AskFirst extends HttpError {
  constructor(
    readonly words: string,
    readonly mark: string,
    message: string,
  ) {
    super(409, 'ask_first', message);
  }
}

export const text = (s: string): CallToolResult => ({ content: [{ type: 'text', text: s }] });
const failed = (s: string): CallToolResult => ({ ...text(s), isError: true });

interface ToolSpec<I extends z.ZodObject> {
  title: string;
  description: string;
  input: I;
  /**
   * For what can't be undone or changes what other people see: Claude Code then asks the person before every call, also
   * where they told it not to ask for this server (https://code.claude.com/docs/en/mcp). Other apps go by the labels.
   */
  asksEveryTime?: true;
  /** More for the description: how an agent asks the person with `code`. Carrel's own agent doesn't: `askedInChat`. */
  asks?: string;
  /** For an argument whose id is of something else than its name says (ids.ts) */
  takes?: TakesIds;
}

/**
 * What a tool that changes things does, for the apps that decide by it whether to ask first (Claude, ChatGPT, Codex)
 * or whether a call may be sent again after the connection broke (Claude Code). They are hints: what a connection may
 * do is checked here, whatever they say. Every tool says all of them, because what is left out counts as the worst.
 * https://modelcontextprotocol.io/specification/2026-07-28/schema#toolannotations
 */
export interface Labels {
  /**
   * false only for what adds: `ADDS`. Changing, moving and taking away are `REPLACES`, also when that is only one of
   * the things the tool can do. Some apps then ask every time. A tool that keeps what was there, where the user can get
   * at it, adds; it says so where it's registered.
   */
  destructiveHint: boolean;
  /** Whether the same call again leaves everything as it is, even if it then says there was nothing to do. */
  idempotentHint: boolean;
  /** Whether it reaches beyond this server, such as by sending an email. */
  openWorldHint: boolean;
}
export const ADDS = { destructiveHint: false, openWorldHint: false };
export const REPLACES = { destructiveHint: true, openWorldHint: false };

interface ChangingToolSpec<I extends z.ZodObject> extends ToolSpec<I> {
  annotations: Labels;
}
type Handler<I extends z.ZodObject> = (
  args: z.output<I>,
  sctx: ServerContext,
) => Promise<string | CallToolResult>;

/** What each tool needs, as it said when it was registered (test/access-declared.test.ts looks). */
export const toolNeeds = new Map<string, Needs>();

/**
 * With Carrel's own agent, Carrel asks the person itself: its words show in the chat with Yes and No, and the answer
 * comes back here past the model, which never sees a code. The question's name is its mark, made from who asks, the
 * words and all they depend on. So a yes counts for just this question: when anything is different by now, it has
 * another name, and it is asked again. A no never comes here (`leaveWaiting` in services/own-agent.ts).
 */
async function askedInChat(
  env: ToolEnv,
  sctx: ServerContext,
  run: (code?: string) => Promise<string | CallToolResult>,
): Promise<string | CallToolResult | InputRequiredResult> {
  const ask = async (e: unknown) => {
    if (!(e instanceof AskFirst)) throw e;
    const words = await withShortIds(env.ctx, e.words);
    // (Most only say what happens.)
    const message = /\?$/m.test(words) ? words : `${words}\nDo you want this?`;
    const question = inputRequired.elicit({ message, requestedSchema: z.object({}) });
    return inputRequired({ inputRequests: { [nameOf(e)]: question } });
  };
  try {
    return await run();
  } catch (e) {
    const answers = sctx.mcpReq.inputResponses as Record<string, { action?: string }> | undefined;
    const yes = e instanceof AskFirst && answers?.[nameOf(e)]?.action === 'accept';
    return yes ? run(e.mark).catch(ask) : ask(e);
  }
}
const nameOf = (e: AskFirst) => `agree_${e.mark}`;

/** An answer as it goes out. (That a task was made is one too, which has to stay the very same: it has no text.) */
async function sent(ctx: PersonCtx, r: CallToolResult): Promise<CallToolResult> {
  if (!r.content?.length) return r;
  const content = [];
  for (const c of r.content)
    content.push(c.type === 'text' ? { ...c, text: await withShortIds(ctx, c.text) } : c);
  return { ...r, content };
}

/** Registers a tool if this token may use it: one that can't be used isn't listed. */
function register<I extends z.ZodObject>(
  env: ToolEnv,
  needs: Needs,
  name: string,
  spec: ToolSpec<I>,
  annotations: Labels & { readOnlyHint: boolean },
  handler: Handler<I>,
) {
  toolNeeds.set(name, needs);
  if (needs.token === 'write' && env.who.scope !== 'write') return;
  if (needs.who === 'owner' && env.ctx.viewer.role !== 'owner') return;
  const own = env.who.ownAgent;
  const input = own && 'code' in spec.input.shape ? spec.input.omit({ code: true }) : spec.input;
  env.server.registerTool(
    name,
    {
      title: spec.title,
      description: spec.asks && !own ? `${spec.description} ${spec.asks}` : spec.description,
      inputSchema: told(input),
      ...(spec.asksEveryTime ? { _meta: { 'anthropic/requiresUserInteraction': true } } : {}),
      annotations: annotations satisfies Required<Omit<ToolAnnotations, 'title'>>,
    },
    // The SDK types callbacks by the schema's inferred output, which TypeScript can't follow through a generic.
    (async (args: z.output<I>, sctx: ServerContext) => {
      try {
        const whole = await withWholeIds(env.ctx, args, spec.takes);
        const run = (code?: string) => handler(code ? { ...whole, code } : whole, sctx);
        const out = await (own ? askedInChat(env, sctx, run) : run());
        if (typeof out === 'object' && isInputRequiredResult(out)) return out;
        return await sent(env.ctx, typeof out === 'string' ? text(out) : out);
      } catch (e) {
        // (Their words may have names in them. Only a question has lines of its own, with names that are clean: agree.ts.)
        if (e instanceof HttpError) {
          const said = await withShortIds(env.ctx, e.message);
          return failed(e instanceof AskFirst ? said : plain(said, 2000));
        }
        if ((e as { code?: string }).code === '22P02') return failed('This id is invalid.');
        log.error('mcp tool failed', {
          tool: name,
          error: e instanceof Error ? (e.stack ?? e.message) : String(e),
        });
        return failed(
          'Something went wrong on the Carrel server. Check if the change was made before you try again.',
        );
      }
    }) as never,
  );
}

/**
 * What apps are told a tool takes, which people's agents read with every question: without what goes without saying.
 * (That is which JSON Schema it is, since MCP has a default, and the largest number there is.) An argument that no
 * tool has is refused rather than left out in silence: an agent would tell the person that it was done.
 */
function told<I extends z.ZodObject>(input: I): I {
  const strict = input.strict();
  const std = strict['~standard'];
  const json = () => {
    const { $schema: _, ...schema } = z.toJSONSchema(strict, { io: 'input' });
    return JSON.parse(
      JSON.stringify(schema, (k, v) =>
        k === 'maximum' && v === Number.MAX_SAFE_INTEGER ? undefined : v,
      ),
    ) as Record<string, unknown>;
  };
  return Object.create(strict, {
    '~standard': { value: { ...std, jsonSchema: { ...std.jsonSchema, input: json } } },
  }) as I;
}

const LOOKS = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
};

/** A tool that only looks things up. */
export const readTool = <I extends z.ZodObject>(
  env: ToolEnv,
  name: string,
  spec: ToolSpec<I>,
  handler: Handler<I>,
) => register(env, READ, name, spec, LOOKS, handler);

/**
 * A tool that only looks at what Read only doesn't mention (connect.ts), such as the trash: it takes Full access,
 * because people who approved Read only weren't told about it.
 */
export const fullReadTool = <I extends z.ZodObject>(
  env: ToolEnv,
  name: string,
  spec: ToolSpec<I>,
  handler: Handler<I>,
) => register(env, WRITE, name, spec, LOOKS, handler);

/** A tool that changes something: only exists with Full access. */
export const writeTool = <I extends z.ZodObject>(
  env: ToolEnv,
  name: string,
  spec: ChangingToolSpec<I>,
  handler: Handler<I>,
) => register(env, WRITE, name, spec, { readOnlyHint: false, ...spec.annotations }, handler);

/** A tool about the server itself: only for whoever runs it, with Full access. */
export const ownerTool = <I extends z.ZodObject>(
  env: ToolEnv,
  name: string,
  spec: ChangingToolSpec<I>,
  handler: Handler<I>,
) => register(env, OWNER_WRITE, name, spec, { readOnlyHint: false, ...spec.annotations }, handler);

/**
 * Keep a line about what a tool changed (Settings, Connections, Recent changes). `tool` says what was done, in the names
 * from when each had a tool of its own: the apps go by them (`detailsLabel` in packages/shared), installed ones too, and
 * so a line from before and one from now are called the same.
 */
export async function noteChange(
  env: ToolEnv,
  tool: string,
  summary: string,
  bookId?: string,
  /** What it takes to undo it, or which ones they were, a line each */
  details?: string[],
) {
  await recordActivity(env.ctx, env.who, {
    tool,
    summary: plain(summary, 500),
    bookId,
    client: env.agent,
    details: details?.map((d) => plain(d, 1000)).join('\n'),
  }).catch((e) => log.warn('could not record token activity', { tool, error: String(e) }));
}

/** Without what wasn't sent. */
export const given = <T extends object>(args: T) =>
  Object.fromEntries(Object.entries(args).filter(([, v]) => v !== undefined)) as {
    [K in keyof T]?: Exclude<T[K], undefined>;
  };

/**
 * For a tool that does several things: refuses the arguments that belong to another of them, before anything happens.
 * Left out in silence, the person would hear that all of it was done, or it would be done to something they didn't mean.
 */
export function mustNotHave(args: object, why: string): void {
  const names = Object.keys(given(args));
  if (names.length)
    throw badRequest(`${why} Nothing was done. Send it again without ${names.join(', ')}.`);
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
  if (a.model) p.model = a.model;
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
    `${plain(label, 500)}. This runs in the background on the Carrel server.\njob_id: ${workId}\n` +
      'Call job_status with this id every 5 to 10 seconds until it’s finished.',
  );
}
