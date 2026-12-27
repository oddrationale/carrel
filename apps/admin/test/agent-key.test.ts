import { expect, it } from 'vite-plus/test';
import { checkKey } from '../src/agent/key.js';

const env = {
  CARREL_CONFIG_DIR: '/nowhere',
  LANGSMITH_SERVER_KEY: 'fake-key',
  LANGSMITH_WORKSPACE_ID: 'fake-workspace',
};

/** LangSmith, which refuses what matches */
function langsmith(refuses = /^$/) {
  const kept: { credential_id: string; owner_id: string }[] = [
    { credential_id: 'of-someone', owner_id: 'someone' },
  ];
  const ask = async (url: unknown, { method, body }: RequestInit = {}) => {
    const path = String(url).replace('https://api.smith.langchain.com', '');
    if (refuses.test(`${method} ${path}`)) return new Response('{}', { status: 403 });
    if (path.endsWith('/principals'))
      return Response.json({ principal: { id: 'made-up' } }, { status: 201 });
    if (path.endsWith('/connections')) {
      const { owner_id } = JSON.parse(body as string).credential;
      kept.push({ credential_id: 'new', owner_id });
      return Response.json({}, { status: 201 });
    }
    if (path.includes('/boxes?')) return Response.json({ sandboxes: [] });
    if (method === 'GET')
      return Response.json({ items: kept.filter((k) => k.owner_id === 'made-up') });
    const at = kept.findIndex((k) => path.endsWith(k.credential_id));
    if (at >= 0) kept.splice(at, 1);
    return new Response(null, { status: at >= 0 ? 204 : 404 });
  };
  return { ask: ask as typeof fetch, kept };
}

it('tries all that the server needs, and leaves nothing behind', async () => {
  const { ask, kept } = langsmith();
  const steps = await checkKey(env, ask);
  expect(steps.map((s) => s.got)).toEqual([201, 201, 200, 204, 200, 200, 404]);
  expect(steps.every((s) => s.ok)).toBe(true);
  expect(kept).toEqual([{ credential_id: 'of-someone', owner_id: 'someone' }]);
});

it('says which right is missing', async () => {
  for (const [refuses, what] of [
    [/principals/, 'name a person'],
    [/connections/, 'store a secret for them'],
    [/DELETE .*credentials/, 'delete it'],
    [/GET .*boxes/, 'see the sandboxes'],
    [/DELETE .*boxes/, 'delete a sandbox'],
  ] as const) {
    const steps = await checkKey(env, langsmith(refuses).ask);
    expect(steps.find((s) => !s.ok)?.what).toBe(what);
  }
});

it('isn’t content with answers that say nothing', async () => {
  for (const [at, what] of [
    [/principals/, 'name a person'],
    [/GET .*credentials/, 'find it'],
    [/GET .*boxes/, 'see the sandboxes'],
  ] as const) {
    const { ask } = langsmith();
    const empty = async (url: string, init?: RequestInit) =>
      at.test(`${init?.method} ${url}`) ? Response.json({ items: [] }) : ask(url, init);
    const steps = await checkKey(env, empty as typeof fetch);
    expect(steps.find((s) => !s.ok)?.what).toBe(what);
  }
});
