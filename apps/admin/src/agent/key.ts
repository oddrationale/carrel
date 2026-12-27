/**
 * Whether a LangSmith key can do what the Carrel server needs it for, before it goes into the server's settings:
 *
 *   mise run agent:key
 *
 * It takes LANGSMITH_SERVER_KEY and LANGSMITH_WORKSPACE_ID from the environment or `agent.env` (settings.ts). It stores
 * a made-up secret for a made-up person and deletes it again, and asks for a sandbox that doesn't exist to be deleted.
 */
import { randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { ConfigError, type Env } from '../config.ts';
import { agentSettings, LANGSMITH } from './settings.ts';

interface Step {
  what: string;
  ok: boolean;
  /** The status it got */
  got: number;
}

export async function checkKey(env: Env, ask: typeof fetch = fetch): Promise<Step[]> {
  const { LANGSMITH_SERVER_KEY: key, LANGSMITH_WORKSPACE_ID: workspace } = agentSettings(
    ['LANGSMITH_SERVER_KEY', 'LANGSMITH_WORKSPACE_ID'] as const,
    env,
  );
  const api = env.LANGSMITH_ENDPOINT || LANGSMITH;
  const steps: Step[] = [];
  const step = async (
    what: string,
    method: string,
    path: string,
    body?: unknown,
    good = (_answer: any, status: number) => status < 300,
  ) => {
    const res = await ask(api + path, {
      method,
      headers: { 'x-api-key': key, 'x-tenant-id': workspace, 'content-type': 'application/json' },
      ...(body ? { body: JSON.stringify(body) } : {}),
      redirect: 'error',
      signal: AbortSignal.timeout(20_000),
    });
    const text = await res.text();
    const answer = res.ok && text ? JSON.parse(text) : undefined;
    steps.push({ what, ok: good(answer, res.status), got: res.status });
    return answer;
  };

  const auth = '/v1/agent-auth';
  const madeUp = { provider: 'trusted_backend', issuer: workspace, subject: randomUUID() };
  const idOf = (answer: any): string | undefined => answer?.principal?.id;
  const owner_id = idOf(
    await step('name a person', 'POST', `${auth}/principals`, madeUp, (a) => !!idOf(a)),
  );
  if (owner_id) {
    const owner = { owner_type: 'user', owner_id };
    await step('store a secret for them', 'POST', `${auth}/connections`, {
      slug: 'carrel',
      display_name: 'Carrel',
      credential: { kind: 'secret', ...owner, value: 'made up' },
    });
    const list = `${auth}/credentials?${new URLSearchParams({ ...owner, slug: 'carrel' })}`;
    // (Theirs only, whatever else the list has.)
    const theirs = (a: any) => a?.items?.find((c: any) => c.owner_id === owner_id)?.credential_id;
    const it = theirs(await step('find it', 'GET', list, undefined, (a) => !!theirs(a)));
    if (it) await step('delete it', 'DELETE', `${auth}/credentials/${it}`);
    await step('see that it’s gone', 'GET', list, undefined, (a) => !!a?.items && !theirs(a));
  }
  // A chat that works with files has a sandbox, which is deleted with it. (Not found: it may delete.)
  const boxes = '/v2/sandboxes/boxes';
  await step('see the sandboxes', 'GET', `${boxes}?limit=1`, undefined, (a) => !!a?.sandboxes);
  const box = `${boxes}/carrel-key-check-${randomUUID().slice(0, 8)}`;
  await step('delete a sandbox', 'DELETE', box, undefined, (_, got) => [204, 404].includes(got));
  return steps;
}

async function main() {
  try {
    const steps = await checkKey(process.env);
    for (const s of steps) console.log(`${s.ok ? 'yes' : 'NO '}  ${s.what} (${s.got})`);
    const all = steps.every((s) => s.ok);
    console.log(all ? 'The key can do what the server needs.' : 'This key isn’t enough.');
    return all ? 0 : 1;
  } catch (e) {
    if (!(e instanceof ConfigError)) throw e;
    console.error(`error: ${e.message}`);
    return 1;
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) process.exitCode = await main();
