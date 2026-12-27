/**
 * What the computers have that Carrel's own agent works with files on: apps/agent/image/Dockerfile and the skills' scripts.
 *
 *   mise run agent:image   builds it at LangSmith, unless it's there already. Takes about 6 minutes.
 *
 * Its name has a hash of all that goes into it, and `agent:deploy` takes the one that belongs to this checkout. An old
 * one stays, for chats that still use it. The settings are those of deploy.ts.
 */
import { createHash } from 'node:crypto';
import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, relative } from 'node:path';
import { pathToFileURL } from 'node:url';
import { Client } from 'langsmith';
import { ConfigError, type Env } from '../config.ts';
import { agentSettings, LANGSMITH } from './settings.ts';

const ROOT = join(import.meta.dirname, '../../../..');
const DOCKERFILE = join(ROOT, 'apps/agent/image/Dockerfile');
const SKILLS = join(ROOT, 'skills');
const GB = 1024 ** 3;

/** (The skills' texts reach the agent another way: apps/agent/skills. So a word changed there makes no new image.) */
const scriptsIn = (skills: string) =>
  readdirSync(skills, { recursive: true, withFileTypes: true })
    .filter((f) => f.isFile() && basename(f.parentPath) === 'scripts')
    .map((f) => relative(skills, join(f.parentPath, f.name)))
    .sort();

export function imageName(dockerfile = DOCKERFILE, skills = SKILLS): string {
  const hash = createHash('sha256').update(readFileSync(dockerfile));
  for (const f of scriptsIn(skills)) hash.update(`\0${f}\0`).update(readFileSync(join(skills, f)));
  return `carrel-files-${hash.digest('hex').slice(0, 12)}`;
}

/** The id of the image that belongs to this checkout, when it's there. */
export async function findImage(env: Env, ask: typeof fetch = fetch): Promise<string | undefined> {
  const name = imageName();
  const res = await ask(
    `${env.LANGSMITH_ENDPOINT || LANGSMITH}/v2/sandboxes/snapshots?name_contains=${name}`,
    {
      headers: {
        'x-api-key': env.LANGSMITH_API_KEY!,
        'x-tenant-id': env.LANGSMITH_WORKSPACE_ID!,
      },
      redirect: 'error',
      signal: AbortSignal.timeout(20_000),
    },
  );
  if (!res.ok) throw new ConfigError(`LangSmith answered ${res.status} when asked for the image.`);
  const { snapshots } = (await res.json()) as {
    snapshots: { id: string; name: string; status: string }[];
  };
  return snapshots.find((s) => s.name === name && s.status === 'ready')?.id;
}

async function main() {
  const folder = mkdtempSync(join(tmpdir(), 'carrel-image-'));
  try {
    const set = agentSettings(
      ['LANGSMITH_API_KEY', 'LANGSMITH_WORKSPACE_ID'] as const,
      process.env,
    );
    const name = imageName();
    const there = await findImage({ ...process.env, ...set });
    if (there) {
      console.log(`${name} is there already.`);
      return;
    }
    cpSync(DOCKERFILE, join(folder, 'Dockerfile'));
    for (const f of scriptsIn(SKILLS)) cpSync(join(SKILLS, f), join(folder, 'skills', f));
    console.log(`Building ${name}. This takes about 6 minutes.`);
    const client = new Client({
      apiKey: set.LANGSMITH_API_KEY,
      workspaceId: set.LANGSMITH_WORKSPACE_ID,
    });
    await client.sandboxes.createSnapshotFromDockerfile(name, 'Dockerfile', 16 * GB, {
      context: folder,
      vCpus: 4,
      memBytes: 8 * GB,
      timeout: 1200,
    });
    console.log('Done. Put the agent on LangSmith with it: mise run agent:deploy');
  } catch (e) {
    if (!(e instanceof ConfigError)) throw e;
    console.error(`error: ${e.message}`);
    process.exitCode = 1;
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) await main();
