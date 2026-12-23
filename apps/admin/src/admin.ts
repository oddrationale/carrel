/**
 * Carrel admin CLI: check a running server, its jobs and access tokens from the terminal.
 *
 *   mise run admin -- <command> [--json]
 *
 * Signs in as the owner once and reuses that device session (see session.ts). The server URL and
 * login come from CARREL_URL / CARREL_EMAIL / CARREL_PASSWORD or ~/.config/carrel/admin.env (see
 * config.ts); without a password, `sign-in` asks for a code. Read-only except `backup` (makes a backup),
 * `deploy`, `sign-in` and `logout`.
 */
import { createWriteStream, mkdirSync, renameSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { ReadableStream as WebReadableStream } from 'node:stream/web';
import { createInterface } from 'node:readline/promises';
import { pathToFileURL } from 'node:url';
import { ApiError, createClient, type Backup, type CarrelClient } from '@carrel/client';
import { ConfigError, DEPLOY_FILE, loadConfig, type AdminConfig, type Env } from './config.js';
import { fileSessionStore, type SessionStore } from './session.js';
import { DeployError, deploy, formatDuration, gitCommit, type Commit } from './deploy.js';
import {
  formatBackup,
  formatBackups,
  formatBytes,
  formatTrash,
  formatBook,
  formatBooks,
  formatJob,
  formatJobs,
  formatSettings,
  formatStatus,
  formatStorage,
  formatTokens,
  formatActivity,
} from './format.js';

export const USAGE = `Usage: mise run admin -- <command> [options]

Commands:
  check             Server version, settings, access tokens and active jobs
  settings          Study settings
  tokens            Access tokens for agents, and what they changed lately
  jobs [--all]      Active jobs (--all: the 50 most recent)
  job <id>          One job (an id prefix is enough)
  books [search]    Books with their ids
  book <id>         A book's editions, read-along and active jobs (an id prefix is enough)
  backups           Database backups on the server, the schedule and off-server copies
  backup            Make a database backup now, wait for it and download it
                    (--latest: download the newest finished one; --out=<dir>, default <config dir>/backups)
  storage           Where the book files are (disk or bucket), and the space they take
  trash             Books in the trash
  deploy            Have the hosting platform deploy the branch \`live\` again, through its deploy webhook, and wait
                    (a new version goes live with \`mise run release:live\`, which moves that branch)
                    (refuses while a job or backup runs unless --force; --no-wait returns once it has started)
  sign-in [code]    Sign in without a password: sends an email and asks for its 6-digit code, or takes a
                    one-time code or link (\`sign-in-link\` on the server makes one)
  logout            End the CLI's saved session

Options:
  --json            Print the raw API response
  --force           deploy: deploy even while a job or backup is running
  --no-wait         deploy: don't wait for the server to restart
  --latest          backup: download the newest backup instead of making one
  --out=<dir>       backup: folder to save the backup in
  --help            Show this help

Login: CARREL_URL, CARREL_EMAIL and CARREL_PASSWORD from the environment, or KEY=value lines in
admin.env in CARREL_CONFIG_DIR (default ~/.config/carrel). Leave the password out when the server
doesn't take any, and use sign-in once. The CLI keeps its session token in admin-session.json in the
same folder; it ends after 90 days without use. \`deploy\` also needs CARREL_DEPLOY_WEBHOOK
(and CARREL_DEPLOY_BRANCH if it isn't live), from the environment, admin.env or dokploy.env.`;

export interface Io {
  env: Env;
  out: (text: string) => void;
  err: (text: string) => void;
  fetch?: typeof fetch;
  /** sign-in: asks for the code. */
  ask?: (question: string) => Promise<string>;
  /** deploy: reads the commit to deploy (default: git), waits and tells time (tests fake these). */
  git?: (branch: string) => Commit | null;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  /** Config loader (tests pass a fixed config). */
  config?: (env: Env) => AdminConfig;
  /** Where the session token is kept (default: admin-session.json in the config folder). */
  session?: (config: AdminConfig) => SessionStore;
}

export interface Args {
  command: string | undefined;
  positionals: string[];
  json: boolean;
  all: boolean;
  force: boolean;
  wait: boolean;
  help: boolean;
  latest: boolean;
  out?: string;
}

export function parseArgs(argv: string[]): Args {
  const args: Args = {
    command: undefined,
    positionals: [],
    json: false,
    all: false,
    force: false,
    wait: true,
    help: false,
    latest: false,
  };
  for (const a of argv) {
    if (a === '--json') args.json = true;
    else if (a === '--all') args.all = true;
    else if (a === '--force') args.force = true;
    else if (a === '--no-wait') args.wait = false;
    else if (a === '--help' || a === '-h') args.help = true;
    else if (a === '--latest') args.latest = true;
    else if (a.startsWith('--out=') && a.length > 6) args.out = a.slice(6);
    else if (a.startsWith('--')) throw new UsageError(`Unknown option ${a}`);
    else if (args.command === undefined) args.command = a;
    else args.positionals.push(a);
  }
  return args;
}

class UsageError extends Error {
  constructor(
    message: string,
    readonly code = 2,
  ) {
    super(message);
  }
}

/** Finds the one item whose id starts with `prefix`. */
export function byPrefix<T extends { id: string }>(items: T[], prefix: string, what: string): T {
  const p = prefix.toLowerCase();
  const hits = items.filter((i) => i.id.toLowerCase().startsWith(p));
  if (hits.length === 1) return hits[0]!;
  throw new UsageError(
    hits.length
      ? `"${prefix}" matches ${hits.length} ${what}s; give more of the id.`
      : `No ${what} "${prefix}".`,
  );
}

type Command = (ctx: {
  client: CarrelClient;
  args: Args;
  config: AdminConfig;
  io: Io;
  /** The session token, for downloads the typed client doesn't cover. */
  token: () => string | null;
}) => Promise<{ data: unknown; text: string }>;

/** Download a finished backup into `dir` (private: the file holds the whole database). */
async function downloadBackup(
  b: Backup,
  dir: string,
  ctx: { config: AdminConfig; io: Io; token: () => string | null },
): Promise<string> {
  if (!b.downloadUrl) throw new UsageError('That backup has no file to download.', 1);
  const res = await (ctx.io.fetch ?? globalThis.fetch)(new URL(b.downloadUrl, ctx.config.url), {
    headers: { authorization: `Bearer ${ctx.token() ?? ''}` },
  });
  if (!res.ok || !res.body)
    throw new UsageError(`Download failed: ${res.status} ${res.statusText}`, 1);
  const name =
    /filename\*?=(?:UTF-8'')?"?([^";]+)"?/i.exec(
      res.headers.get('content-disposition') ?? '',
    )?.[1] ?? `carrel-backup-${b.id.slice(0, 8)}.dump`;
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = join(dir, decodeURIComponent(name).replace(/[/\\]/g, '_'));
  const partial = `${file}.partial`;
  try {
    await pipeline(
      Readable.fromWeb(res.body as unknown as WebReadableStream),
      createWriteStream(partial, { mode: 0o600 }),
    );
    renameSync(partial, file);
  } catch (e) {
    rmSync(partial, { force: true });
    throw e;
  }
  return file;
}

const COMMANDS: Record<string, Command> = {
  async storage({ client }) {
    const r = await client.storage();
    return { data: r, text: formatStorage(r) };
  },
  async backups({ client }) {
    const r = await client.backups();
    return { data: r, text: formatBackups(r) };
  },
  async backup({ client, args, config, io, token }) {
    const sleep = io.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
    const now = io.now ?? Date.now;
    let b: Backup | undefined;
    if (args.latest) {
      b = (await client.backups()).items.find((x) => x.status === 'done' && x.downloadUrl);
      if (!b) throw new UsageError('There is no finished backup on the server yet.', 1);
    } else {
      const started = await client.backUpNow();
      if (!args.json) io.out('Backing up…');
      const deadline = now() + 30 * 60_000;
      for (;;) {
        b = (await client.backups()).items.find((x) => x.id === started.id);
        if (!b) throw new UsageError('The backup disappeared from the server.', 1);
        if (b.status === 'done') break;
        if (b.status === 'failed')
          throw new UsageError(`The backup failed: ${b.error ?? 'unknown error'}`, 1);
        if (now() > deadline)
          throw new UsageError('Gave up waiting for the backup after 30 minutes.', 1);
        await sleep(2000);
      }
    }
    const file = await downloadBackup(b, args.out ?? join(config.configDir, 'backups'), {
      config,
      io,
      token,
    });
    return {
      data: { backup: b, file },
      text: `${formatBackup(b, b.uploaded)}\nSaved to ${file}${b.sizeBytes ? ` (${formatBytes(b.sizeBytes)})` : ''}.`,
    };
  },
  async trash({ client }) {
    const t = await client.trash();
    return { data: t, text: formatTrash(t) };
  },
  async check({ client, config }) {
    const [status, settings, tokens, jobs] = await Promise.all([
      client.status(),
      client.settings(),
      client.accessTokens().catch((e: unknown) => {
        // A server from before access tokens.
        if (e instanceof ApiError && e.isNotFound) return { items: [] };
        throw e;
      }),
      client.jobs(true),
    ]);
    return {
      data: { status, settings, tokens: tokens.items, jobs: jobs.items },
      text: [
        formatStatus(status, config.url),
        '',
        formatSettings(settings),
        '',
        formatTokens(tokens.items),
        '',
        formatJobs(jobs.items, true),
      ].join('\n'),
    };
  },
  async settings({ client }) {
    const s = await client.settings();
    return { data: s, text: formatSettings(s) };
  },
  async tokens({ client }) {
    const [t, a] = await Promise.all([client.accessTokens(), client.tokenActivity()]);
    return {
      data: { tokens: t.items, activity: a.items },
      text: `${formatTokens(t.items)}\n\n${formatActivity(a.items.slice(0, 20))}`,
    };
  },
  async jobs({ client, args }) {
    const { items } = await client.jobs(!args.all);
    return { data: items, text: formatJobs(items, !args.all) };
  },
  async job({ client, args }) {
    const id = args.positionals[0];
    if (!id) throw new UsageError('job needs an id.');
    const { items } = await client.jobs(false);
    const job = byPrefix(items, id, 'job');
    return { data: job, text: formatJob(job) };
  },
  async books({ client, args }) {
    const q = args.positionals.join(' ');
    const res = await client.books({ q: q || undefined, sort: 'title', limit: 500 });
    return { data: res, text: formatBooks(res.items, res.total) };
  },
  async book({ client, args }) {
    const id = args.positionals[0];
    if (!id) throw new UsageError('book needs an id.');
    let fullId = id;
    if (!/^[0-9a-f-]{36}$/i.test(id)) {
      const { items } = await client.books({ limit: 500 });
      fullId = byPrefix(items, id, 'book').id;
    }
    const b = await client.book(fullId);
    return { data: b, text: formatBook(b) };
  },
  async deploy({ client, args, config, io }) {
    if (!config.deployWebhook) throw new UsageError('deploy needs CARREL_DEPLOY_WEBHOOK.');
    try {
      const r = await deploy(
        {
          webhook: config.deployWebhook,
          branch: config.deployBranch ?? 'live',
          force: args.force,
          wait: args.wait,
        },
        {
          status: () => client.status(),
          activeJobs: async () => (await client.jobs(true)).items,
          backups: async () => (await client.backups()).items,
          commit: io.git ?? gitCommit,
          fetch: io.fetch ?? globalThis.fetch,
          sleep: io.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms))),
          now: io.now ?? Date.now,
          progress: args.json ? () => {} : io.out,
        },
      );
      const text = r.status
        ? `${formatStatus(r.status, config.url)} is back after ${formatDuration(r.waitedMs)}.`
        : 'Not waiting for the restart (--no-wait).';
      return { data: r, text };
    } catch (e) {
      if (e instanceof DeployError) throw new UsageError(e.message, 1);
      throw e;
    }
  },
};

/** Runs the CLI. Returns the process exit code. */
export async function run(argv: string[], io: Io): Promise<number> {
  let args: Args;
  try {
    args = parseArgs(argv);
  } catch (e) {
    io.err(`${(e as Error).message}\n\n${USAGE}`);
    return 2;
  }
  if (args.help || !args.command) {
    (args.help ? io.out : io.err)(USAGE);
    return args.help ? 0 : 2;
  }
  if (!Object.hasOwn(COMMANDS, args.command) && !['logout', 'sign-in'].includes(args.command)) {
    io.err(`Unknown command "${args.command}".\n\n${USAGE}`);
    return 2;
  }

  let config: AdminConfig;
  try {
    config = (io.config ?? loadConfig)(io.env);
  } catch (e) {
    if (e instanceof ConfigError) {
      io.err(e.message);
      return 2;
    }
    throw e;
  }

  if (args.command === 'deploy' && !config.deployWebhook) {
    io.err(
      `deploy needs CARREL_DEPLOY_WEBHOOK: the hosting platform's deploy webhook URL, in the ` +
        `environment or in ${join(config.configDir, DEPLOY_FILE)} (keep it private, chmod 600).`,
    );
    return 2;
  }

  const session = io.session?.(config) ?? fileSessionStore(config);
  let token = session.load();
  const client = createClient({
    baseUrl: config.url,
    getToken: () => token,
    fetch: io.fetch,
  });
  const device = { deviceName: 'Carrel admin CLI', kind: 'device' } as const;
  const keep = (auth: { token: string }) => {
    token = auth.token;
    session.save(token);
  };
  const signIn = async () => {
    const { email, password } = config;
    if (!password) throw new UsageError(`Not signed in. ${HOW_TO_SIGN_IN}`, 1);
    try {
      keep(await client.login({ email, password, ...device }));
    } catch (e) {
      if (e instanceof ApiError && e.code === 'passwords_off')
        throw new UsageError(`Passwords are turned off on this server. ${HOW_TO_SIGN_IN}`, 1);
      throw e;
    }
  };
  const signInWithCode = async () => {
    const given = args.positionals.join(' ');
    // (Whatever was saved isn't sent along.)
    token = null;
    if (given) return keep(await client.signInWithCode({ code: given, ...device }));
    const { request } = await client.askForEmail({ email: config.email });
    const code = await (io.ask ?? askInTerminal)(
      'If CARREL_EMAIL can sign in there, an email is on its way. Its 6-digit code: ',
    );
    keep(await client.signInWithEmailCode({ request, code, ...device }));
  };

  try {
    if (args.command === 'logout') {
      if (token) await client.logout().catch(ignoreUnauthorized);
      session.clear();
      io.out('Signed out.');
      return 0;
    }
    if (args.command === 'sign-in') {
      await signInWithCode();
      io.out('Signed in. The session is saved.');
      return 0;
    }
    const command = COMMANDS[args.command]!;
    // A recovery deploy can be needed precisely because nobody can sign in.
    if (!token && !(args.command === 'deploy' && args.force)) await signIn();
    let result;
    try {
      result = await command({ client, args, config, io, token: () => token });
    } catch (e) {
      // The saved session ended (signed out elsewhere or the server's database was reset).
      if (!(e instanceof ApiError && e.isUnauthorized)) throw e;
      session.clear();
      token = null;
      await signIn();
      result = await command({ client, args, config, io, token: () => token });
    }
    io.out(args.json ? JSON.stringify(result.data, null, 2) : result.text);
    return 0;
  } catch (e) {
    if (e instanceof UsageError) {
      io.err(e.message);
      return e.code;
    }
    if (e instanceof ApiError) {
      io.err(
        e.status === 0
          ? `Can't reach ${config.url}: ${e.message}`
          : `${config.url} answered ${e.status} (${e.code}): ${e.message}`,
      );
      return 1;
    }
    throw e;
  }
}

const HOW_TO_SIGN_IN = 'Run `mise run admin -- sign-in` once; it asks for a code from an email.';

async function askInTerminal(question: string): Promise<string> {
  const terminal = createInterface({ input: process.stdin, output: process.stderr });
  try {
    return await terminal.question(question);
  } finally {
    terminal.close();
  }
}

function ignoreUnauthorized(e: unknown) {
  if (!(e instanceof ApiError && e.isUnauthorized)) throw e;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  process.exitCode = await run(process.argv.slice(2), {
    env: process.env,
    out: (t) => console.log(t),
    err: (t) => console.error(t),
  });
}
