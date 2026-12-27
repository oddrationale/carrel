/** The settings about Carrel's own agent: from the environment, or from `agent.env` in the Carrel config folder. */
import { join } from 'node:path';
import { ConfigError, configDir, parseEnvFile, readIfExists, type Env } from '../config.ts';

export const LANGSMITH = 'https://api.smith.langchain.com';

export function agentSettings<N extends string>(
  names: readonly N[],
  env: Env,
  read: (path: string) => string | null = readIfExists,
): Record<N, string> {
  const file = join(configDir(env), 'agent.env');
  const saved = parseEnvFile(read(file) ?? '');
  const all = Object.fromEntries(names.map((n) => [n, env[n] || saved[n] || ''])) as Record<
    N,
    string
  >;
  const missing = names.filter((n) => !all[n]);
  if (missing.some((name) => name === 'ASK_CARREL_PRIVATE'))
    throw new ConfigError(`Add ASK_CARREL_PRIVATE=on or ASK_CARREL_PRIVATE=off to ${file}.`);
  if (missing.length)
    throw new ConfigError(
      `Missing ${missing.join(', ')}. Set them in the environment or in ${file}.`,
    );
  return all;
}
