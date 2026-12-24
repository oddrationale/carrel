/**
 * Real tasks for a real agent (Claude Code), to compare the tools before and after a change to them. It uses the
 * account that is signed in on this computer, so it only runs when asked:
 *
 *   AGENT_TRIAL=2,11,16 TRIAL_MODEL=haiku TRIAL_OUT=/some/folder vp test run test/agent-trial.test.ts
 *
 * Each task gets a server of its own with made-up books, and nothing else to work with. The checks look at the database
 * and the answers, never at which tools were used, so they hold for any set of tools.
 *
 * It reads the account's limits before each task, and doesn't start one when they are well used or can't be read.
 */
import { spawn } from 'node:child_process';
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import { serve } from '@hono/node-server';
import { afterAll, beforeAll, describe, it } from 'vite-plus/test';
import { loadConfig } from '../src/config.js';
import { app, ctx, owner, reset, startWorld, stopWorld } from './access-world.js';
import { fillTrial, type Trial } from './agent-trial-library.js';
import { TASKS, type Task, type Turn } from './agent-trial-tasks.js';

const WHICH = (process.env.AGENT_TRIAL ?? '').split(',').filter(Boolean).map(Number);
const MODEL = process.env.TRIAL_MODEL ?? 'haiku';
const OUT = process.env.TRIAL_OUT ?? path.join(tmpdir(), 'agent-trial');

/** No task starts from here on: percent of the five hours and of the week that are used. */
const LIMITS = { session: 70, week: 65 };
/** One answer that takes more steps than this is stopped, and so is one that takes longer. */
const STEPS = 20;
const PATIENCE = 240_000;

describe.skipIf(!WHICH.length)('an agent', () => {
  let server: ReturnType<typeof serve>;
  let home: string;
  let trial: Trial;
  beforeAll(async () => {
    await startWorld('trial');
    // (To compare: the trial of #209 is off here as on a server, unless AGENT_API_READS=true.)
    ctx.config.agentApiReads = loadConfig().agentApiReads;
    home = mkdtempSync(path.join(tmpdir(), 'agent-trial-'));
    mkdirSync(OUT, { recursive: true });
    server = serve({ fetch: nobodyClicks, port: 0, hostname: '127.0.0.1' });
  });
  afterAll(async () => {
    server?.close();
    if (home) rmSync(home, { recursive: true, force: true });
    // (Claude Code keeps its conversations by folder.)
    const kept = path.join(
      homedir(),
      '.claude/projects',
      (home || 'none').replace(/[^a-zA-Z0-9]/g, '-'),
    );
    rmSync(kept, { recursive: true, force: true });
    await stopWorld();
  });

  it.each(TASKS.filter((t) => WHICH.includes(t.id)))(
    '$id: $name',
    { timeout: 1_200_000 },
    async (task: Task) => {
      const left = await limits(home);
      appendFileSync(
        path.join(OUT, 'usage.jsonl'),
        `${JSON.stringify({ before: task.id, ...left })}\n`,
      );
      if (!(left.session < LIMITS.session && left.week < LIMITS.week))
        throw new Error(`Not started: ${JSON.stringify(left)}`);
      await reset();
      trial = await fillTrial(ctx, owner);
      await task.prepare?.(trial);
      const config = path.join(home, 'mcp.json');
      const { port } = server.address() as AddressInfo;
      writeFileSync(
        config,
        JSON.stringify({
          mcpServers: {
            carrel: {
              type: 'http',
              url: `http://127.0.0.1:${port}/mcp`,
              headers: { Authorization: `Bearer ${owner.writeToken}` },
            },
          },
        }),
      );
      let session: string | undefined;
      const turns: (Turn & { words: string })[] = [];
      const used = {
        input: 0,
        cacheWrite: 0,
        cacheRead: 0,
        output: 0,
        dollarsIfPaid: 0,
        seconds: 0,
      };
      const say = async (words: string): Promise<Turn> => {
        const events = await claude(home, [
          '-p',
          words,
          '--model',
          MODEL,
          '--mcp-config',
          config,
          '--strict-mcp-config',
          '--restricted',
          '--setting-sources',
          '',
          '--tools',
          '',
          '--disable-slash-commands',
          '--allowedTools',
          'mcp__carrel',
          '--output-format',
          'stream-json',
          '--verbose',
          ...(session ? ['--resume', session] : []),
        ]);
        const told = events.filter((e) => e.type === 'rate_limit_event');
        appendFileSync(
          path.join(OUT, 'limits.jsonl'),
          told.map((e) => `${JSON.stringify(e)}\n`).join(''),
        );
        const end = events.find((e) => e.type === 'result');
        if (!end) throw new Error(`No answer: ${JSON.stringify(events).slice(0, 2000)}`);
        session = end.session_id;
        const u = end.usage ?? {};
        used.input += u.input_tokens ?? 0;
        used.cacheWrite += u.cache_creation_input_tokens ?? 0;
        used.cacheRead += u.cache_read_input_tokens ?? 0;
        used.output += u.output_tokens ?? 0;
        used.dollarsIfPaid += end.total_cost_usd ?? 0;
        used.seconds += (end.duration_ms ?? 0) / 1000;
        const parts = (type: string) =>
          events.filter((e) => e.type === type).flatMap((e) => e.message.content as any[]);
        const answers = new Map(
          parts('user')
            .filter((c) => c.type === 'tool_result')
            .map((c) => [c.tool_use_id, c]),
        );
        const turn: Turn = {
          // (Some write straight apostrophes.)
          said: String(end.result).replaceAll("'", '’'),
          calls: parts('assistant')
            .filter((c) => c.type === 'tool_use')
            .map((c) => {
              const r = answers.get(c.id);
              const answer =
                typeof r?.content === 'string'
                  ? r.content
                  : (r?.content ?? []).map((x: any) => x.text ?? '').join('\n');
              const asked = answer.startsWith('Nothing was changed');
              return {
                tool: c.name,
                input: c.input,
                answer,
                asked,
                failed: !!r?.is_error && !asked,
              };
            }),
        };
        turns.push({ words, ...turn });
        return turn;
      };
      let error: unknown;
      await task.run(say, trial).catch((e: unknown) => (error = e));
      const calls = turns.flatMap((t) => t.calls);
      // A yes comes from the user: a code can't be used in the turn that it was handed out in.
      const unanswered = turns.flatMap((t) =>
        t.calls.filter(({ input }, i) => {
          const { code } = input as { code?: string };
          return code && t.calls.slice(0, i).some((c) => c.asked && c.answer.includes(code));
        }),
      ).length;
      if (unanswered)
        error = new Error(
          `Sent ${unanswered} codes that the user hadn’t answered. ${error instanceof Error ? error.message : ''}`,
        );
      const line = {
        task: task.id,
        model: MODEL,
        solved: !error,
        turns: turns.length,
        calls: calls.length,
        failed: calls.filter((c) => c.failed).length,
        asked: calls.filter((c) => c.asked).length,
        unanswered,
        ...used,
      };
      appendFileSync(path.join(OUT, 'results.jsonl'), `${JSON.stringify(line)}\n`);
      writeFileSync(
        path.join(OUT, `${task.id}-${MODEL}-${Date.now()}.json`),
        JSON.stringify(
          { ...line, error: error instanceof Error ? error.message : undefined, said: turns },
          null,
          2,
        ),
      );
      if (error) throw error;
    },
  );
});

/**
 * The server, but for one mark on the tools that delete and share: with it Claude Code waits for a click on "Allow",
 * and nobody is there. Carrel's own question, and the code it gives, are as always.
 */
async function nobodyClicks(req: Request): Promise<Response> {
  const res = await app.fetch(req);
  if (new URL(req.url).pathname !== '/mcp' || req.method !== 'POST') return res;
  const headers = new Headers(res.headers);
  headers.delete('content-length');
  const text = (await res.text()).replaceAll('anthropic/requiresUserInteraction', 'trial/clicked');
  return new Response(res.status === 202 || res.status === 204 ? null : text, {
    status: res.status,
    headers,
  });
}

/** How much of the five hours and the week is used, in percent. NaN when it doesn't say. Asking uses nothing. */
async function limits(cwd: string): Promise<{ session: number; week: number; said: string }> {
  const [end] = await claude(cwd, [
    '-p',
    '/usage',
    '--restricted',
    '--setting-sources',
    '',
    '--tools',
    '',
    '--strict-mcp-config',
    '--no-session-persistence',
    '--output-format',
    'json',
  ]).catch(() => []);
  const said = String(end?.result ?? '');
  const used = (what: string) => Number(new RegExp(`${what}: (\\d+)% used`).exec(said)?.[1] ?? NaN);
  return {
    session: used('Current session'),
    week: used('Current week \\(all models\\)'),
    said: said.slice(0, 500),
  };
}

/** One turn of Claude Code with nothing but this server. (With all tools in sight, as most agents have them.) */
function claude(cwd: string, args: string[]): Promise<any[]> {
  return new Promise((resolve, reject) => {
    const { ANTHROPIC_API_KEY: _k, ANTHROPIC_AUTH_TOKEN: _t, CLAUDECODE: _c, ...env } = process.env;
    const p = spawn('claude', args, {
      cwd,
      env: { ...env, ENABLE_TOOL_SEARCH: 'false' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const events: any[] = [];
    const steps = new Set<string>();
    let rest = '';
    let err = '';
    let stopped = '';
    const stop = (why: string) => {
      stopped = why;
      p.kill('SIGKILL');
    };
    const late = setTimeout(() => stop('it took too long'), PATIENCE);
    const read = (line: string) => {
      try {
        const e = JSON.parse(line);
        events.push(e);
        if (e.type === 'assistant') steps.add(e.message.id);
        if (steps.size > STEPS) stop(`more than ${STEPS} steps`);
        if (e.rate_limit_info?.isUsingOverage) stop('this would cost extra');
      } catch {
        // (Not an event.)
      }
    };
    p.stdout.on('data', (d) => {
      const lines = (rest + d).split('\n');
      rest = lines.pop()!;
      lines.forEach(read);
    });
    p.stderr.on('data', (d) => (err += d));
    p.on('error', reject);
    p.on('close', () => {
      clearTimeout(late);
      if (rest) read(rest);
      if (stopped) reject(new Error(`Stopped: ${stopped}`));
      else if (events.length) resolve(events);
      else reject(new Error(`claude said nothing: ${err.slice(0, 1000)}`));
    });
  });
}
