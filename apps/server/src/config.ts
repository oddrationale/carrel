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
  };
}

export const config = loadConfig();
