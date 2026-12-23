/**
 * Where the admin CLI finds the server and the owner's login. Nothing here is ever stored in the repo:
 * the values come from environment variables, or from `admin.env` in the Carrel config folder
 * (CARREL_CONFIG_DIR, default ~/.config/carrel), which the build scripts already use for the keystore
 * and tokens. Environment variables win over the file.
 */
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export type Env = Record<string, string | undefined>;

export interface AdminConfig {
  /** Server address, e.g. "https://carrel.example.com" (no /api/v1). */
  url: string;
  email: string;
  /** Not needed when `sign-in` has saved a session, e.g. on a server without passwords. */
  password?: string;
  /** The Carrel config folder. */
  configDir: string;
  /** Deploy webhook of the hosting platform (`deploy`); it only starts a deploy of this app. */
  deployWebhook?: string;
  /** Branch the platform deploys (default live, which `mise run release:live` moves). */
  deployBranch?: string;
}

export const CONFIG_FILE = 'admin.env';
/** Optional second file for the deploy webhook, so it can be kept apart from the login. */
export const DEPLOY_FILE = 'dokploy.env';

export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConfigError';
  }
}

export function configDir(env: Env): string {
  return env.CARREL_CONFIG_DIR || join(env.HOME || homedir(), '.config', 'carrel');
}

/** Parses `KEY=value` lines. Allows comments, blank lines, `export ` and quoted values. */
export function parseEnvFile(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const m = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line);
    if (!m) continue;
    let value = m[2]!;
    const quoted = /^(['"])(.*)\1$/.exec(value);
    if (quoted) value = quoted[2]!;
    out[m[1]!] = value;
  }
  return out;
}

function readIfExists(path: string): string | null {
  try {
    return readFileSync(path, 'utf8');
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw e;
  }
}

export function loadConfig(
  env: Env,
  read: (path: string) => string | null = readIfExists,
): AdminConfig {
  const dir = configDir(env);
  const file = join(dir, CONFIG_FILE);
  const text = read(file);
  const deployText = read(join(dir, DEPLOY_FILE));
  const fromFile = {
    ...(deployText === null ? {} : parseEnvFile(deployText)),
    ...(text === null ? {} : parseEnvFile(text)),
  };
  const pick = (key: string) => env[key] || fromFile[key] || '';
  const url = pick('CARREL_URL')
    .replace(/\/+$/, '')
    .replace(/\/api\/v1$/, '');
  const email = pick('CARREL_EMAIL');
  const password = pick('CARREL_PASSWORD');
  const missing = [
    ['CARREL_URL', url],
    ['CARREL_EMAIL', email],
  ]
    .filter(([, v]) => !v)
    .map(([k]) => k);
  if (missing.length) {
    throw new ConfigError(
      `Missing ${missing.join(', ')}. Set them in the environment or in ${file} ` +
        `(one KEY=value per line; keep it private, e.g. chmod 600).`,
    );
  }
  if (!/^https?:\/\//.test(url)) {
    throw new ConfigError(`CARREL_URL must start with http:// or https:// (got "${url}").`);
  }
  const config: AdminConfig = { url, email, ...(password ? { password } : {}), configDir: dir };
  const webhook = pick('CARREL_DEPLOY_WEBHOOK');
  if (webhook) config.deployWebhook = webhook;
  const branch = pick('CARREL_DEPLOY_BRANCH');
  if (branch) config.deployBranch = branch;
  return config;
}
