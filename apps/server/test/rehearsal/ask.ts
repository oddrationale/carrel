/**
 * Part of run.ts: ask one version of the server's code things about one database, and write down its answers or
 * how long they take. It runs as a process of its own, so that two versions of the code never meet.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';

interface AgentTool {
  name: string;
  args: Record<string, unknown>;
}
export interface Questions {
  /** apps/server of the version to ask */
  code: string;
  databaseUrl: string;
  /** An empty folder: a backup has no book files */
  dir: string;
  session: string;
  token: string;
  /** The time it is while asking, so that two versions agree on what is due */
  now: number;
  urls: string[];
  /** `was`: how a version that still has that tool is asked the same */
  tools: (AgentTool & { was?: AgentTool })[];
  /** Do these first, one after the other */
  acts?: { method: string; url: string; body?: unknown }[];
  /** Ask each url this many times and answer with the median, in ms, instead */
  times?: number;
}
export type Answers = Record<string, { status: number; body: unknown } | number>;

const [inFile, outFile] = process.argv.slice(2);
const q = JSON.parse(readFileSync(inFile!, 'utf8')) as Questions;

if (!q.times) {
  const Real = Date;
  globalThis.Date = class extends Real {
    constructor(...args: unknown[]) {
      super(...((args.length ? args : [q.now]) as [number]));
    }
    static override now() {
      return q.now;
    }
  } as DateConstructor;
}

const load = (file: string) => import(pathToFileURL(path.join(q.code, 'src', file)).href);
const { createApp } = await load('api/app.ts');
const { connect } = await load('db/index.ts');
const { loadConfig } = await load('config.ts');
const dirs = Object.fromEntries(
  ['libraryDir', 'sourcesDir', 'backupDir', 'uploadDir', 'workDir', 'webDir', 'readerDir'].map(
    (k) => [k, path.join(q.dir, k)],
  ),
);
mkdirSync(dirs.libraryDir!, { recursive: true });
// Nothing from this computer's settings: no bucket, no mail, no address.
const config = {
  ...loadConfig({}),
  ...dirs,
  databaseUrl: q.databaseUrl,
  publicUrl: 'http://localhost',
  sessionSecret: 'rehearsal',
};
const db = connect(config.databaseUrl, { max: 4 });
const app = createApp({ sql: db.sql, config });
const out: Answers = {};

const get = async (url: string, method = 'GET', data?: unknown) => {
  const headers: Record<string, string> = { authorization: `Bearer ${q.session}` };
  if (data !== undefined) headers['content-type'] = 'application/json';
  const body = data === undefined ? undefined : JSON.stringify(data);
  return answer(await app.request(`/api/v1${url}`, { method, headers, body }));
};
const answer = async (res: Response) => {
  const text = await res.text();
  let body: unknown = text;
  try {
    body = JSON.parse(text);
  } catch {
    /* not JSON */
  }
  return { status: res.status as number, body };
};

for (const [i, a] of (q.acts ?? []).entries()) {
  // (A moment later each time: cards answered at the very same one come in any order.)
  q.now += 1000;
  out[`act ${a.method} ${a.url} (${i + 1})`] = await get(a.url, a.method, a.body);
}
if (q.times) {
  for (const url of q.urls) {
    const took: number[] = [];
    for (let i = 0; i < q.times + 3; i++) {
      const t0 = performance.now();
      const { status } = await get(url);
      if (status !== 200) throw new Error(`${url}: ${status}`);
      // (The first few warm up.)
      if (i >= 3) took.push(performance.now() - t0);
    }
    took.sort((a, b) => a - b);
    out[url] = took[Math.floor(took.length / 2)]!;
  }
} else {
  const rest = [...q.urls];
  const one = async () => {
    for (let url = rest.shift(); url; url = rest.shift()) out[url] = await get(url);
  };
  await Promise.all([one(), one(), one(), one()]);
  const client = new Client({ name: 'rehearsal', version: '1.0.0' });
  await client.connect(
    new StreamableHTTPClientTransport(new URL('http://localhost/mcp'), {
      requestInit: { headers: { authorization: `Bearer ${q.token}` } },
      fetch: (async (url: string | URL, init?: RequestInit) =>
        app.request(String(url), init)) as typeof fetch,
    }),
  );
  const here = new Set((await client.listTools()).tools.map((t) => t.name));
  for (const { was, ...is } of q.tools) {
    const { name, args } = was && here.has(was.name) ? was : is;
    const r: any = await client.callTool({ name, arguments: args });
    const text = (r.content ?? []).map((c: any) => c.text).join('\n');
    // (Under one name in both.)
    out[`tool ${(was ?? is).name} ${JSON.stringify((was ?? is).args)}`] = {
      status: r.isError ? 400 : 200,
      body: text,
    };
  }
  await client.close();
}
writeFileSync(outFile!, JSON.stringify(out));
await db.close();
process.exit(0);
