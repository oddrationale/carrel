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
  corsOrigins: string[];
  watchPolling: boolean;
  scanCron: string;
  autoSource: boolean;
  serverName: string;
  /** OpenRouter API base (tests point it at a mock). */
  openrouterBaseUrl: string;
  /** OPENROUTER_API_KEY: when set it wins over the key saved in Settings. */
  openrouterApiKey?: string;
  /** Narration work files (clips, chapter audio) while a job runs; default LIBRARY_DIR/.carrel-work */
  workDir: string;
  /** Longest single file of a narrated audiobook (default 8 hours); tests set it lower. */
  audiobookMaxPartMs?: number;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const publicUrl = env.PUBLIC_URL ?? `http://localhost:${env.PORT ?? 3000}`;
  return {
    databaseUrl: env.DATABASE_URL ?? 'postgres://carrel:carrel@localhost:55432/carrel',
    publicUrl,
    sessionSecret: env.SESSION_SECRET ?? randomBytes(32).toString('hex'),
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
    corsOrigins: (env.CORS_ORIGINS ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
    watchPolling: bool(env.WATCH_POLLING, false),
    scanCron: env.SCAN_CRON ?? '*/30 * * * *',
    autoSource: bool(env.AUTO_SOURCE, true),
    serverName: env.SERVER_NAME ?? 'Carrel',
    openrouterBaseUrl: (env.OPENROUTER_BASE_URL ?? 'https://openrouter.ai/api/v1').replace(
      /\/+$/,
      '',
    ),
    ...(env.OPENROUTER_API_KEY?.trim() ? { openrouterApiKey: env.OPENROUTER_API_KEY.trim() } : {}),
    workDir: path.resolve(
      env.WORK_DIR ?? path.join(env.LIBRARY_DIR ?? '/data/library', '.carrel-work'),
    ),
  };
}

export const config = loadConfig();
