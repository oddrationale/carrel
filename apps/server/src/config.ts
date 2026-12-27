import path from 'node:path';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { randomBytes } from 'node:crypto';
import { isIP } from 'node:net';
import { EmailAddress } from '@carrel/shared';

const here = path.dirname(fileURLToPath(import.meta.url));
/** apps/server (works from src/ under tsx and from dist/ when built) */
export const SERVER_ROOT = path.resolve(here, '..');

function firstExisting(cands: string[]): string {
  for (const c of cands) if (existsSync(c)) return c;
  return cands[0]!;
}

function bool(v: string | undefined, dflt: boolean): boolean {
  if (v === undefined || v === '') return dflt;
  return ['1', 'true', 'yes', 'on'].includes(v.toLowerCase());
}

export const VERSION = process.env.CARREL_VERSION ?? 'dev';
/** When this server process started (GET /status), so tools can tell that a deploy restarted it. */
export const STARTED_AT = new Date().toISOString();

export interface Config {
  databaseUrl: string;
  publicUrl: string;
  sessionSecret: string;
  libraryDir: string;
  sourcesDir: string;
  port: number;
  webDir: string;
  readerDir: string;
  migrationsDir: string;
  cookieSecure: boolean;
  /**
   * Reverse proxies in front of this server (TRUSTED_PROXIES, default 1; 0 when there is none), which
   * tells whose address in X-Forwarded-For to believe.
   */
  trustedProxies: number;
  corsOrigins: string[];
  watchPolling: boolean;
  /**
   * Cron for the scheduled scan of the source folders (SCAN_CRON, default 05:00 every day, after the backup and
   * the trash). New files are normally noticed by watching; this is for what watching misses.
   */
  scanCron: string;
  autoSource: boolean;
  serverName: string;
  /** Temporary work files (splitting long audiobooks); default LIBRARY_DIR/.carrel-work */
  workDir: string;
  /** Days a book stays in the trash before the worker deletes it for good (TRASH_DAYS; 0 = never). */
  trashDays: number;
  /** Database backups (pg_dump files); default LIBRARY_DIR/.carrel-backups */
  backupDir: string;
  /** Cron for automatic backups (BACKUP_CRON, default 03:00 every day); null when set to "off". */
  backupCron: string | null;
  backupKeepDaily: number;
  backupKeepWeekly: number;
  /** Folder with pg_dump, pg_restore and psql when they aren't on PATH (PG_BIN_DIR). */
  pgBinDir?: string;
  /** Off-server copies of backups in an S3-compatible bucket (BACKUP_S3_*). */
  backupS3?: S3Config;
  /** Keep the library's book files in an S3-compatible bucket instead of on this disk (LIBRARY_S3_*). */
  libraryS3?: S3Config;
  /** Time zone for cron schedules (TZ). */
  timezone: string;
  /** Files uploaded through the API wait here until added to a book; default LIBRARY_DIR/.carrel-uploads */
  uploadDir?: string;
  /** Largest single upload (UPLOAD_MAX_MB, default 4096 MB). */
  maxUploadBytes?: number;
  /** Skill folders offered to agents over MCP (SKILLS_DIR); default the repo's `skills/` folder. */
  skillsDir?: string;
  /** Whether agents can look for reading operations of the API and run them (AGENT_API_READS): a trial, #209. */
  agentApiReads: boolean;
  /** Carrel's own agent at LangSmith (services/own-agent.ts). Without it there is none. */
  agent?: AgentConfig;
  /** What is wrong with its settings, for the owner. Then `agent` isn't set. */
  agentProblem?: string;
  /** How to send email (SMTP_*, MAIL_FROM). Without it nobody can sign in by email. */
  mail?: MailConfig;
  /** What is wrong with those settings, for the owner. Then `mail` isn't set. */
  mailProblem?: string;
}

export interface AgentConfig {
  members?: boolean;
  /** Where the agent answers */
  url: string;
  /** Shows the agent that this server asks. Whoever has it can ask for anyone. */
  secret: string;
  /** LangSmith's own API, which keeps people's tokens for the agent, and this server's key for it */
  api: string;
  key: string;
  workspace: string;
}

export interface MailConfig {
  host: string;
  port: number;
  auth?: { user: string; pass: string };
  from: { name: string; address: string };
  /** Tests only: a certificate to trust, and less patience. */
  ca?: string;
  timeoutMs?: number;
}

export interface S3Config {
  /** e.g. https://s3.us-west-002.backblazeb2.com or https://<account>.r2.cloudflarestorage.com */
  endpoint: string;
  bucket: string;
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
  /** Key prefix inside the bucket, e.g. "carrel/" */
  prefix: string;
  /** Path-style URLs (endpoint/bucket/key); false uses bucket.endpoint/key. */
  pathStyle: boolean;
}

function int(v: string | undefined, dflt: number): number {
  const n = Number(v);
  return v !== undefined && v.trim() !== '' && Number.isFinite(n) && n >= 0 ? Math.floor(n) : dflt;
}

/** A bucket from `<name>_ENDPOINT`, `<name>_BUCKET` and so on; undefined unless all four needed ones are set. */
export function s3FromEnv(
  env: NodeJS.ProcessEnv,
  name: 'BACKUP_S3' | 'LIBRARY_S3' = 'BACKUP_S3',
  defaultPrefix = 'carrel/',
): S3Config | undefined {
  const endpoint = env[`${name}_ENDPOINT`]?.trim();
  const bucket = env[`${name}_BUCKET`]?.trim();
  const accessKeyId = env[`${name}_ACCESS_KEY_ID`]?.trim();
  const secretAccessKey = env[`${name}_SECRET_ACCESS_KEY`]?.trim();
  if (!endpoint || !bucket || !accessKeyId || !secretAccessKey) return undefined;
  let prefix = env[`${name}_PREFIX`]?.trim() ?? defaultPrefix;
  if (prefix && !prefix.endsWith('/')) prefix += '/';
  return {
    endpoint: (/^https?:\/\//.test(endpoint) ? endpoint : `https://${endpoint}`).replace(
      /\/+$/,
      '',
    ),
    bucket,
    region: env[`${name}_REGION`]?.trim() || 'auto',
    accessKeyId,
    secretAccessKey,
    prefix: prefix.replace(/^\/+/, ''),
    pathStyle: bool(env[`${name}_PATH_STYLE`], true),
  };
}

/**
 * Email, from SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASSWORD and MAIL_FROM. None of them: no email. Something
 * missing or wrong: no email either, and `mailProblem` says what. It never holds a value, only names.
 */
export function mailFromEnv(env: NodeJS.ProcessEnv): Pick<Config, 'mail' | 'mailProblem'> {
  const [host, portText, user, pass, fromText] = (
    ['SMTP_HOST', 'SMTP_PORT', 'SMTP_USER', 'SMTP_PASSWORD', 'MAIL_FROM'] as const
  ).map((name) => env[name]?.trim() ?? '') as [string, string, string, string, string];
  if (!host && !user && !pass && !fromText) return {};
  const problem = (what: string) => ({
    mailProblem: `Email is off: ${what} Fix it in the server’s settings and start Carrel again.`,
  });

  const missing = [
    ...(host ? [] : ['SMTP_HOST']),
    ...(fromText ? [] : ['MAIL_FROM']),
    ...(user && !pass ? ['SMTP_PASSWORD'] : []),
    ...(pass && !user ? ['SMTP_USER'] : []),
  ];
  if (missing.length)
    return problem(`${missing.join(' and ')} ${missing.length > 1 ? 'are' : 'is'} missing.`);
  if (!/^[a-z0-9.-]+$/i.test(host) && !isIP(host))
    return problem('SMTP_HOST isn’t the name of a mail server, such as smtp.example.com.');
  const port = portText ? Number(portText) : 587;
  if (!Number.isInteger(port) || port < 1 || port > 65535)
    return problem('SMTP_PORT isn’t a port. It’s usually 465 or 587.');
  // `Carrel <carrel@example.com>`, with or without quotes (some platforms keep those of a .env file).
  const from = /^(?:"?([^"<>]*?)"?\s*<([^<>]+)>|([^<>\s]+))$/.exec(
    fromText.replace(/^(["'])(.*)\1$/, '$2').trim(),
  );
  const address = EmailAddress.safeParse(from?.[2] ?? from?.[3]);
  if (!address.success)
    return problem('MAIL_FROM isn’t a sender, such as Carrel <carrel@example.com>.');
  return {
    mail: {
      host,
      port,
      ...(user ? { auth: { user, pass } } : {}),
      from: { name: from?.[1] || 'Carrel', address: address.data },
    },
  };
}

/**
 * Carrel's own agent. None of its settings: no agent. Something missing or wrong: no agent either, and `agentProblem`
 * says what, by name only. (LANGSMITH_ENDPOINT alone is no attempt: it has a value that is right for most.)
 */
export function agentFromEnv(env: NodeJS.ProcessEnv): Pick<Config, 'agent' | 'agentProblem'> {
  const names = [
    'LANGSMITH_AGENT_URL',
    'MDA_INGRESS_SECRET',
    'LANGSMITH_API_KEY',
    'LANGSMITH_WORKSPACE_ID',
  ] as const;
  const [address, secret, key, workspace] = names.map((n) => env[n]?.trim() ?? '') as [
    string,
    string,
    string,
    string,
  ];
  const missing = names.filter((n) => !env[n]?.trim());
  if (missing.length === names.length) return {};
  const problem = (what: string) => ({ agentProblem: `Ask Carrel is off: ${what}` });
  if (missing.length)
    return problem(`${missing.join(' and ')} ${missing.length > 1 ? 'are' : 'is'} missing.`);
  // Secrets go to both, so nothing in between may read along.
  const origin = (text: string) => {
    const url = URL.parse(text);
    const here = url?.hostname === 'localhost' || url?.hostname === '127.0.0.1';
    return url && (url.protocol === 'https:' || (here && url.protocol === 'http:'))
      ? url.origin
      : null;
  };
  const url = origin(address);
  const api = origin(env.LANGSMITH_ENDPOINT?.trim() || 'https://api.smith.langchain.com');
  if (!url) return problem('LANGSMITH_AGENT_URL must start with https://.');
  if (!api) return problem('LANGSMITH_ENDPOINT must start with https://.');
  return {
    agent: {
      url,
      secret,
      api,
      key,
      workspace,
      ...(env.ASK_CARREL_MEMBERS === 'on' ? { members: true } : {}),
    },
  };
}

const MAKE_ONE =
  'Make one with `openssl rand -hex 32`, put it in .env as SESSION_SECRET and start Carrel again. ' +
  'Your library and sign-ins stay as they are; download links made before stop working.';

/**
 * What is wrong with SESSION_SECRET, which signs download links. Only the
 * placeholder stops the server: refusing more would break servers that run today.
 */
export function secretProblem(
  env: NodeJS.ProcessEnv = process.env,
): { refuse: boolean; message: string } | null {
  const secret = env.SESSION_SECRET?.trim();
  if (!secret) return null; // a new one each start
  if (secret === 'change-me' && env.NODE_ENV !== 'development')
    return {
      refuse: true,
      message:
        'Carrel can’t start: SESSION_SECRET is still the example from .env.example, which everyone can read. ' +
        MAKE_ONE,
    };
  if (secret.length < 32)
    return {
      refuse: false,
      message: `SESSION_SECRET is short, so it may be guessed. ${MAKE_ONE}`,
    };
  return null;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const publicUrl = env.PUBLIC_URL ?? `http://localhost:${env.PORT ?? 3000}`;
  const backupS3 = s3FromEnv(env);
  const libraryS3 = s3FromEnv(env, 'LIBRARY_S3', 'library/');
  return {
    databaseUrl: env.DATABASE_URL ?? 'postgres://carrel:carrel@localhost:55432/carrel',
    publicUrl,
    sessionSecret: env.SESSION_SECRET || randomBytes(32).toString('hex'),
    libraryDir: path.resolve(env.LIBRARY_DIR ?? '/data/library'),
    sourcesDir: path.resolve(env.SOURCES_DIR ?? '/data/sources'),
    port: Number(env.PORT ?? 3000),
    webDir: path.resolve(
      env.WEB_DIR ?? firstExisting([path.resolve(SERVER_ROOT, '../web/dist'), '/app/web']),
    ),
    readerDir: path.resolve(
      env.READER_DIR ??
        firstExisting([path.resolve(SERVER_ROOT, '../../packages/reader/dist'), '/app/reader']),
    ),
    migrationsDir: path.resolve(env.MIGRATIONS_DIR ?? path.join(SERVER_ROOT, 'drizzle')),
    cookieSecure: bool(env.COOKIE_SECURE, publicUrl.startsWith('https://')),
    trustedProxies: int(env.TRUSTED_PROXIES, 1),
    corsOrigins: (env.CORS_ORIGINS ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
    watchPolling: bool(env.WATCH_POLLING, false),
    scanCron: env.SCAN_CRON?.trim() || '0 5 * * *',
    autoSource: bool(env.AUTO_SOURCE, true),
    serverName: env.SERVER_NAME ?? 'Carrel',
    workDir: path.resolve(
      env.WORK_DIR ?? path.join(env.LIBRARY_DIR ?? '/data/library', '.carrel-work'),
    ),
    trashDays: int(env.TRASH_DAYS, 30),
    backupDir: path.resolve(
      env.BACKUP_DIR ?? path.join(env.LIBRARY_DIR ?? '/data/library', '.carrel-backups'),
    ),
    backupCron: ['off', 'false', 'no', '0', 'none'].includes(
      (env.BACKUP_CRON ?? '').trim().toLowerCase(),
    )
      ? null
      : env.BACKUP_CRON?.trim() || '0 3 * * *',
    backupKeepDaily: int(env.BACKUP_KEEP_DAILY, 7),
    backupKeepWeekly: int(env.BACKUP_KEEP_WEEKLY, 4),
    ...(env.PG_BIN_DIR?.trim() ? { pgBinDir: path.resolve(env.PG_BIN_DIR.trim()) } : {}),
    ...(backupS3 ? { backupS3 } : {}),
    ...(libraryS3 ? { libraryS3 } : {}),
    timezone: env.TZ?.trim() || 'UTC',
    uploadDir: path.resolve(
      env.UPLOAD_DIR ?? path.join(env.LIBRARY_DIR ?? '/data/library', '.carrel-uploads'),
    ),
    maxUploadBytes: int(env.UPLOAD_MAX_MB, 4096) * 1024 * 1024,
    ...mailFromEnv(env),
    ...agentFromEnv(env),
    agentApiReads: bool(env.AGENT_API_READS, false),
    skillsDir: path.resolve(
      env.SKILLS_DIR ?? firstExisting([path.resolve(SERVER_ROOT, '../../skills'), '/app/skills']),
    ),
  };
}

export const config = loadConfig();
