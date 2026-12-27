/**
 * Puts Carrel's own agent (apps/agent) on LangSmith, or checks that it could:
 *
 *   mise run agent:deploy -- --check   looks at the settings and the key and builds the agent; changes nothing there
 *   mise run agent:deploy              builds it and puts it in the place of the one that runs
 *
 * The settings come from the environment, or from `agent.env` in the Carrel config folder:
 *
 *   LANGSMITH_API_KEY, LANGSMITH_WORKSPACE_ID   where the agent goes
 *   MDA_INGRESS_SECRET                          a long random text; the Carrel server has the same one
 *   CARREL_URL                                  the server's address, such as https://carrel.example.com
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { ConfigError, configDir, parseEnvFile, readIfExists, type Env } from '../config.ts';

const AGENT = join(import.meta.dirname, '../../../agent');
const NAMES = ['LANGSMITH_API_KEY', 'LANGSMITH_WORKSPACE_ID', 'MDA_INGRESS_SECRET', 'CARREL_URL'];
const WEEK = 7 * 24 * 60 * 60 * 1000;

export interface Calls {
  /** Arguments of `mda`, LangSmith's own command. Deploying also gets the path of a file with `settings`. */
  args: string[][];
  env: Env;
  /** What the agent finds in its environment where it runs. Without the key: LangSmith gives it its own. */
  settings: string;
}

export function calls(
  argv: string[],
  env: Env,
  read: (path: string) => string | null = readIfExists,
  now = Date.now(),
): Calls {
  const other = argv.find((a) => a !== '--check');
  if (other) throw new ConfigError(`Unknown option ${other}. There is only --check.`);
  const file = join(configDir(env), 'agent.env');
  const saved = parseEnvFile(read(file) ?? '');
  const pick = (name: string) => env[name] || saved[name] || '';
  const missing = NAMES.filter((name) => !pick(name));
  if (missing.length)
    throw new ConfigError(
      `Missing ${missing.join(', ')}. Set them in the environment or in ${file}.`,
    );
  // LangSmith calls the server from outside, with people's tokens.
  const url = URL.parse(pick('CARREL_URL'));
  if (url?.protocol !== 'https:') throw new ConfigError('CARREL_URL must start with https://.');
  if (pick('MDA_INGRESS_SECRET').length < 32)
    throw new ConfigError('MDA_INGRESS_SECRET must have at least 32 characters.');

  return {
    args: argv.length
      ? [['connections', 'list'], ['build']]
      : [['deploy', '--yes', '--context-strategy', 'overwrite', '--env-file']],
    env: {
      ...env,
      LANGSMITH_API_KEY: pick('LANGSMITH_API_KEY'),
      LANGSMITH_WORKSPACE_ID: pick('LANGSMITH_WORKSPACE_ID'),
      CARREL_URL: url.origin,
      // `mda` picks versions with npm, which doesn't know the week in pnpm-workspace.yaml.
      npm_config_before: new Date(now - WEEK).toISOString(),
    },
    settings: `MDA_INGRESS_SECRET=${pick('MDA_INGRESS_SECRET')}\nCARREL_URL=${url.origin}\n`,
  };
}

function main() {
  // (In memory where there is such a folder. Only this user can read either.)
  const folder = mkdtempSync(join(process.env.XDG_RUNTIME_DIR ?? tmpdir(), 'carrel-agent-'));
  const file = join(folder, 'settings');
  try {
    const { args, env, settings } = calls(process.argv.slice(2), process.env);
    writeFileSync(file, settings, { mode: 0o600 });
    for (const a of args) {
      const { status, error } = spawnSync(
        join(AGENT, 'node_modules/.bin/mda'),
        a.at(-1) === '--env-file' ? [...a, file] : a,
        { cwd: AGENT, env: env as NodeJS.ProcessEnv, stdio: 'inherit' },
      );
      if (error) throw error;
      if (status) return status;
    }
    return 0;
  } catch (e) {
    if (!(e instanceof ConfigError)) throw e;
    console.error(`error: ${e.message}`);
    return 1;
  } finally {
    for (const f of [folder, join(AGENT, '.mda')]) rmSync(f, { recursive: true, force: true });
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) process.exitCode = main();
