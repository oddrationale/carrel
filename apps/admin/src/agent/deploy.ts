/**
 * Puts Carrel's own agent (apps/agent) on LangSmith, or checks that it could:
 *
 *   mise run agent:deploy -- --check   looks at the settings and the key and builds the agent; changes nothing there
 *   mise run agent:deploy              builds it and puts it in the place of the one that runs
 *
 * The settings come from the environment, or from `agent.env` in the Carrel config folder:
 *
 *   LANGSMITH_API_KEY, LANGSMITH_WORKSPACE_ID   where the agent goes
 *   ASK_CARREL_PRIVATE                         on disables agent tracing, off restores it
 *                                             Also clear Store trace content at the Gateway.
 *   MDA_INGRESS_SECRET                          a long random text; the Carrel server has the same one
 *   CARREL_URL                                  the server's address, such as https://carrel.example.com
 *
 * For narration and transcripts, which cost money, it also takes a key of OpenRouter: OPENROUTER_API_KEY, or the file
 * `openrouter.key` there. Without one, Ask Carrel says that it can't do that.
 *
 * It takes the image that `mise run agent:image` made (image.ts).
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { ConfigError, type Env } from '../config.ts';
import { findImage } from './image.ts';
import { agentSettings, audioKey } from './settings.ts';

const AGENT = join(import.meta.dirname, '../../../agent');
const NAMES = [
  'LANGSMITH_API_KEY',
  'LANGSMITH_WORKSPACE_ID',
  'MDA_INGRESS_SECRET',
  'CARREL_URL',
  'ASK_CARREL_PRIVATE',
] as const;
const WEEK = 7 * 24 * 60 * 60 * 1000;

export interface Calls {
  /** Arguments of `mda`, LangSmith's own command. Deploying also gets the path of a file with `settings`. */
  args: string[][];
  env: Env;
  /** What the agent finds in its environment where it runs. Without the key: LangSmith gives it its own. */
  settings: string;
  privacy: boolean;
}

export function calls(
  argv: string[],
  env: Env,
  read?: (path: string) => string | null,
  now = Date.now(),
): Calls {
  const other = argv.find((a) => a !== '--check');
  if (other) throw new ConfigError(`Unknown option ${other}. There is only --check.`);
  const set = agentSettings(NAMES, env, read);
  const mode = set.ASK_CARREL_PRIVATE;
  if (mode !== 'on' && mode !== 'off')
    throw new ConfigError('Set ASK_CARREL_PRIVATE to on or off.');
  const privacy = mode === 'on';
  // LangSmith calls the server from outside, with people's tokens.
  const url = URL.parse(set.CARREL_URL);
  if (url?.protocol !== 'https:') throw new ConfigError('CARREL_URL must start with https://.');
  if (set.MDA_INGRESS_SECRET.length < 32)
    throw new ConfigError('MDA_INGRESS_SECRET must have at least 32 characters.');

  const audio = audioKey(env, read);

  return {
    args: argv.length
      ? [['connections', 'list'], ['build']]
      : [['deploy', '--yes', '--context-strategy', 'overwrite', '--env-file']],
    env: {
      ...env,
      LANGSMITH_API_KEY: set.LANGSMITH_API_KEY,
      LANGSMITH_WORKSPACE_ID: set.LANGSMITH_WORKSPACE_ID,
      CARREL_URL: url.origin,
      // `mda` picks versions with npm, which doesn't know the week in pnpm-workspace.yaml.
      npm_config_before: new Date(now - WEEK).toISOString(),
    },
    privacy,
    // Set both directions explicitly. A redeploy can keep old environment variables.
    settings: [
      `MDA_INGRESS_SECRET=${set.MDA_INGRESS_SECRET}`,
      `CARREL_URL=${url.origin}`,
      `LANGSMITH_TRACING=${!privacy}`,
      'LANGSMITH_TRACING_V2=false',
      'LANGCHAIN_TRACING_V2=false',
      'LANGCHAIN_TRACING=false',
      `LANGSMITH_HIDE_INPUTS=${privacy}`,
      `LANGSMITH_HIDE_OUTPUTS=${privacy}`,
      `LANGSMITH_HIDE_METADATA=${privacy}`,
      // (A word, not nothing: that could leave the old key there.)
      `CARREL_AUDIO_KEY=${audio || 'off'}`,
      '',
    ].join('\n'),
  };
}

async function main() {
  // (In memory where there is such a folder. Only this user can read either.)
  const folder = mkdtempSync(join(process.env.XDG_RUNTIME_DIR ?? tmpdir(), 'carrel-agent-'));
  const file = join(folder, 'settings');
  try {
    const { args, env, settings, privacy } = calls(process.argv.slice(2), process.env);
    console.log(
      privacy
        ? 'The next deploy disables agent tracing. Check that Store trace content is off in Gateway policies.'
        : 'The next deploy enables agent tracing. Traces can include chat text.',
    );
    const image = await findImage(env);
    if (!image)
      throw new ConfigError('The image for files isn’t there. Run mise run agent:image first.');
    env.AGENT_IMAGE_ID = image;
    writeFileSync(file, `${settings}AGENT_IMAGE_ID=${image}\n`, { mode: 0o600 });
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

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) process.exitCode = await main();
