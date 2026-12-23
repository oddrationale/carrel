import path from 'node:path';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { randomBytes } from 'node:crypto';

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

export const VERSION = process.env.CARREL_VERSION ?? '0.1.0';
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
  /** Offer the built-in librarian (LIBRARIAN, off by default). Off, the apps show nothing of it. */
  librarian: boolean;
  /**
   * Where the librarian's agent service listens (AGENT_URL, e.g. http://agent:3100). Without it there
   * is no librarian. The role `all` starts one itself, when LIBRARIAN is on.
   */
  agentUrl?: string;
  /** Port the role `agent` listens on (AGENT_PORT, default 3100). */
  agentPort?: number;
  /** How the agent service reaches this server (INTERNAL_URL, default http://127.0.0.1:PORT). */
  internalUrl?: string;
  /** The model provider: OpenRouter, or another address that speaks the same API. */
  openrouterBaseUrl?: string;
  /** Use this key instead of one saved in Settings (OPENROUTER_API_KEY). */
  openrouterApiKey?: string;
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

const MAKE_ONE =
  'Make one with `openssl rand -hex 32`, put it in .env as SESSION_SECRET and start Carrel again. ' +
  'Your library and sign-ins stay as they are; download links made before stop working, and a saved OpenRouter key has to be added again.';

/**
 * What is wrong with SESSION_SECRET, which signs download links and encrypts saved keys. Only the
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
    scanCron: env.SCAN_CRON ?? '*/30 * * * *',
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
    librarian: bool(env.LIBRARIAN, false),
    ...(bool(env.LIBRARIAN, false) && env.AGENT_URL?.trim()
      ? { agentUrl: env.AGENT_URL.trim().replace(/\/+$/, '') }
      : {}),
    agentPort: int(env.AGENT_PORT, 3100),
    internalUrl: (env.INTERNAL_URL?.trim() || `http://127.0.0.1:${env.PORT ?? 3000}`).replace(
      /\/+$/,
      '',
    ),
    openrouterBaseUrl: (env.OPENROUTER_BASE_URL?.trim() || 'https://openrouter.ai/api/v1').replace(
      /\/+$/,
      '',
    ),
    ...(env.OPENROUTER_API_KEY?.trim() ? { openrouterApiKey: env.OPENROUTER_API_KEY.trim() } : {}),
    skillsDir: path.resolve(
      env.SKILLS_DIR ?? firstExisting([path.resolve(SERVER_ROOT, '../../skills'), '/app/skills']),
    ),
  };
}

export const config = loadConfig();
