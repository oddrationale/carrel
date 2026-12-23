import { describe, expect, it } from 'vite-plus/test';
import type { Comparison } from '../src/release/compare.js';
import {
  goBack,
  goLive,
  hider,
  parseOptions,
  type LiveDeps,
  type Options,
  type State,
} from '../src/release/live.js';
import type { ReleaseFacts } from '../src/release/publish.js';

const [OLD, NEW] = ['0'.repeat(40), '1'.repeat(40)];
const RUNTIME = 'r'.repeat(40);

interface World {
  /** Files that differ between the two versions */
  changed?: string[];
  /** What happens to rows meanwhile */
  differences?: Comparison['differences'];
  /** Commands that fail, by a word in them */
  fails?: string;
  runtime?: string;
  compose?: string;
  digest?: string;
  wrongVersion?: boolean;
  served?: string | null;
  jobs?: number;
  /** The server doesn't answer */
  down?: boolean;
}

/** A server at 0.4.0, and release 0.5.0 checked out. */
function world(w: World = {}) {
  let live = OLD;
  let running = '0.4.0';
  let served = w.served === undefined ? '0.4.0' : w.served;
  let clock = Date.parse('2026-12-23T10:05:00Z');
  let jobs = w.jobs ?? 0;
  const files = w.changed ?? ['apps/mobile/src/a.tsx'];
  const did: string[] = [];
  const lines: string[] = [];
  const states = new Map<string, State>();
  const version = (ref: string) =>
    ref.startsWith(OLD) || ref.startsWith('v0.4.0') ? '0.4.0' : '0.5.0';
  const git = (...args: string[]): string => {
    const [command, ...rest] = args;
    const last = rest.at(-1)!;
    if (command === 'status' || command === 'fetch') return '';
    if (command === 'rev-parse')
      return last === 'origin/live' ? live : last.includes('v0.4.0') ? OLD : NEW;
    if (command === 'merge-base') return OLD;
    if (command === 'push') {
      live = last.split(':')[0]!;
      did.push(`live → ${version(live)}`);
      return '';
    }
    if (command === 'diff') return files.join('\n');
    if (command === 'ls-tree')
      return ['0000_a.sql', ...files].filter((f) => f.endsWith('.sql')).join('\n');
    if (command === 'show') {
      if (last.endsWith('Dockerfile')) return `ARG CARREL_VERSION=${version(last)}`;
      if (last.endsWith('app.config.ts')) return `const EAS_PROJECT_ID = '${'a'.repeat(36)}';`;
      if (last.endsWith('docker-compose.yml'))
        return `image: ghcr.io/oddrationale/carrel:${version(last)} ${version(last) === '0.5.0' ? (w.compose ?? '') : ''}`;
      return '';
    }
    throw new Error(`git ${args.join(' ')}`);
  };
  const facts = (v: string): ReleaseFacts => ({
    version: v,
    commit: v === '0.5.0' ? NEW : OLD,
    image: 'ghcr.io/oddrationale/carrel',
    digest: 'sha256:right',
    android: {
      runtimeVersion: v === '0.5.0' ? (w.runtime ?? RUNTIME) : RUNTIME,
      versionCode: 1,
      apk: `carrel-${v}.apk`,
      sha256: 'x',
    },
  });
  const deps: LiveDeps = {
    git,
    admin: (async (name: string, ...options: string[]) => {
      if (w.down && !options.includes('--force')) throw new Error('Can’t reach <server>');
      if (name === 'check') return { status: { version: running } };
      if (name === 'backups') return { items: [] };
      if (name === 'jobs')
        return Array.from({ length: jobs > 0 ? jobs-- : 0 }, () => ({ kind: 'scan' }));
      did.push(name);
      if (name === 'backup') return { backup: {}, file: `/private/${did.length}.dump` };
      if (name !== 'deploy') throw new Error(name);
      running = w.wrongVersion ? running : version(live);
      return { status: { version: running } };
    }) as LiveDeps['admin'],
    async command(bin, ...args) {
      const line = [bin, ...args].join(' ');
      const name = /rehearse|check:live|update|republish/.exec(line)![0];
      did.push(name);
      if (w.fails === name) return false;
      if (name === 'update') served = '0.5.0';
      if (name === 'republish') served = '0.4.0';
      return true;
    },
    fetch: (async (url: string) => {
      const release = /download\/v([\d.]+)\/release\.json/.exec(url)?.[1];
      if (release) return Response.json(facts(release));
      if (url.includes('/token')) return Response.json({ token: 't' });
      if (url.includes('/manifests/'))
        return Response.json(
          { manifests: ['amd64', 'arm64'].map((architecture) => ({ platform: { architecture } })) },
          { headers: { 'docker-content-digest': w.digest ?? 'sha256:right' } },
        );
      if (served === null) return new Response(null, { status: 204 });
      const manifest = {
        metadata: { updateGroup: `group-${served}` },
        extra: { expoClient: { version: served } },
      };
      return new Response(
        `--b\r\ncontent-disposition: form-data; name="manifest"\r\ncontent-type: application/json\r\n\r\n${JSON.stringify(manifest)}\r\n--b--\r\n`,
      );
    }) as typeof fetch,
    compare: () => ({
      migrations: { before: 1, after: git('ls-tree').split('\n').length },
      tables: 3,
      rows: 100,
      differences: w.differences ?? [],
    }),
    state: { read: (v) => states.get(v) ?? null, write: (v, s) => void states.set(v, { ...s }) },
    say: (l) => lines.push(l),
    sleep: async (ms) => {
      clock += ms;
    },
    now: () => clock,
  };
  const go = (change: Partial<Options> = {}) => {
    const options = { dryRun: false, accept: [], ...change };
    return options.back === undefined ? goLive(deps, options) : goBack(deps, options);
  };
  return {
    go,
    did,
    lines,
    fail: (what?: string) => (w.fails = what),
    down: (is: boolean) => (w.down = is),
    served: () => served,
  };
}

const ALL = ['backup', 'live → 0.5.0', 'deploy', 'backup', 'check:live'];
const DATABASE = ['apps/server/drizzle/0001_b.sql'];

describe('going live', () => {
  it('backs up, deploys, compares, looks and updates the apps, once', async () => {
    const { go, did, lines } = world();
    await go();
    expect(did).toEqual([...ALL, 'update']);
    await go();
    expect(did).toHaveLength(ALL.length + 1);
    expect(lines.at(-1)).toContain('live already');
    expect(lines.join('\n')).not.toContain('/private');
  });
  it('changes nothing in a dry run', async () => {
    const { go, did } = world({ changed: DATABASE });
    await go({ dryRun: true });
    expect(did).toEqual([]);
  });
  it('leaves the apps alone when they didn’t change', async () => {
    const { go, did } = world({ changed: ['apps/web/src/a.tsx'] });
    await go();
    expect(did).toEqual(ALL);
  });
  it('says so when phones need a new app, and publishes nothing', async () => {
    const { go, did, lines } = world({ runtime: 'other', served: null });
    await go();
    expect(did).toEqual(ALL);
    expect(lines.at(-1)).toContain('carrel-0.5.0.apk');
  });
  it('updates an app that came with the version before and never had an update', async () => {
    const { go, did } = world({ served: null });
    await go();
    expect(did).toContain('update');
  });
  it('waits for jobs', async () => {
    const { go, did, lines } = world({ jobs: 2 });
    await go();
    expect(lines.some((l) => l.includes('to finish (scan)'))).toBe(true);
    expect(did).toContain('deploy');
  });
  it('rehearses a change of the database first, and stops if that goes wrong', async () => {
    const w = world({ changed: DATABASE, fails: 'rehearse' });
    await expect(w.go()).rejects.toThrow('Nothing has changed on the server');
    expect(w.did).toEqual(['backup', 'rehearse']);
    await w.go({ accept: ['rehearsal'] });
    expect(w.did.slice(2)).toEqual(ALL);
  });
  it.each([
    [{ digest: 'sha256:wrong' }, "isn't the one"],
    [{ compose: '${NEEDED:?set it}' }, 'NEEDED'],
  ] as [World, string][])('stops before anything happens: %j', async (w, why) => {
    const { go, did } = world(w);
    await expect(go()).rejects.toThrow(new RegExp(why));
    expect(did).toEqual([]);
  });
  it('stops when the server doesn’t become the new version', async () => {
    const { go, did } = world({ wrongVersion: true });
    await expect(go()).rejects.toThrow('not 0.5.0');
    expect(did.at(-1)).toBe('deploy');
  });
  it('stops at lost rows, also when run again, until somebody accepts them', async () => {
    const lost = [{ table: 'books', before: 9, after: 8, gone: 1, fresh: 0 }];
    const { go, did } = world({ differences: lost });
    await expect(go()).rejects.toThrow('books: 9 rows before, 8 after');
    await expect(go()).rejects.toThrow('books');
    expect(did.filter((d) => d === 'deploy')).toHaveLength(1);
    await go({ accept: ['books'] });
    expect(did.slice(-2)).toEqual(['check:live', 'update']);
  });
  it('takes it up again where it stopped', async () => {
    const w = world({ fails: 'check:live' });
    await expect(w.go()).rejects.toThrow('look at the live server failed');
    w.fail();
    await w.go();
    expect(w.did).toEqual([...ALL, 'check:live', 'update']);
  });
});

describe('going back', () => {
  it('runs the version before and gives phones their app back', async () => {
    const { go, did, served } = world();
    await go();
    did.length = 0;
    await go({ back: '' });
    expect(did).toEqual(['backup', 'live → 0.4.0', 'deploy', 'check:live', 'republish']);
    expect(served()).toBe('0.4.0');
    // …and forward again.
    did.length = 0;
    await go();
    expect(did).toEqual([...ALL, 'update']);
  });
  it('refuses when the database changed, until it is ready', async () => {
    const { go, did } = world({ changed: DATABASE });
    await go();
    did.length = 0;
    await expect(go({ back: '' })).rejects.toThrow('0001');
    expect(did).toEqual([]);
    await go({ back: '', accept: ['database'] });
    expect(did).toContain('live → 0.4.0');
  });
  it('works when the new version doesn’t even start', async () => {
    const w = world();
    await w.go();
    w.down(true);
    w.did.length = 0;
    await expect(w.go({ back: '' })).rejects.toThrow('no_backup');
    expect(w.did).toEqual([]);
    await w.go({ back: '', accept: ['no_backup'] });
    expect(w.did).toEqual(['live → 0.4.0', 'deploy', 'check:live', 'republish']);
  });
  it('finishes an interrupted way back instead of going further', async () => {
    const w = world();
    await w.go();
    w.did.length = 0;
    w.fail('check:live');
    await expect(w.go({ back: '' })).rejects.toThrow('the look at it failed');
    w.fail();
    await w.go({ back: '' });
    expect(w.did.slice(-2)).toEqual(['check:live', 'republish']);
    expect(w.did.filter((d) => d.startsWith('live'))).toEqual(['live → 0.4.0']);
    await expect(w.go({ back: '' })).rejects.toThrow('know what ran before 0.4.0');
  });
});

it('reads its options', () => {
  expect(parseOptions(['--', '--back=0.4.0', '--accept=books,settings'])).toEqual({
    dryRun: false,
    back: '0.4.0',
    accept: ['books', 'settings'],
  });
  expect(parseOptions(['--force'])).toBeNull();
  expect(parseOptions(['--back=main'])).toBeNull();
});

it('hides everything private', () => {
  const hide = hider({
    url: 'https://carrel.example.com',
    email: 'me@example.com',
    password: 'secret',
    configDir: '/x',
    deployWebhook: 'https://host.example.com/api/deploy/token',
  });
  expect(
    hide(
      'https://carrel.example.com/x carrel.example.com me@example.com secret https://host.example.com/api/deploy/token host.example.com',
    ),
  ).toBe('<server>/x <server> <email> <password> <webhook> <webhook>');
});
