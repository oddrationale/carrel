import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vite-plus/test';
import type { Comparison } from '../src/release/compare.js';
import {
  goBack,
  withReleaseLock,
  goLive,
  hider,
  parseOptions,
  type LiveDeps,
  type Options,
  type State,
} from '../src/release/live.js';
import type { ReleaseFacts } from '../src/release/publish.js';

const [OLD, NEW] = ['0'.repeat(40), '1'.repeat(40)];
const RUNTIME = 'a'.repeat(40);

interface World {
  /** Files that differ between the two versions */
  changed?: string[];
  /** The same for another version than the one that is live */
  changedSince?: Record<string, string[]>;
  /** The version that the release's APK was built for, when it isn't its own */
  built?: string;
  /** What happens to rows meanwhile */
  differences?: Comparison['differences'];
  compareBreaks?: string;
  /** Commands that fail, by a word in them */
  fails?: string;
  /** What a failed look at the server says */
  saw?: string[];
  runtime?: string;
  compose?: string;
  digest?: string;
  wrongVersion?: boolean;
  moved?: boolean;
  unhealthy?: boolean;
  wrongMigrations?: boolean;
  previousDigest?: string;
  served?: string | null;
  jobs?: number;
  /** A scan that runs while the nth backup is made */
  scanDuringBackup?: number[];
  /** A scan that starts right before the nth deploy */
  scanBeforeDeploy?: number[];
  /** The server is making a backup by itself for this many looks */
  ownBackup?: number;
  /** …which starts right after the first backup */
  ownBackupLater?: boolean;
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
  let ownBackup = w.ownBackup ?? 0;
  let [backups, deploys] = [0, 0];
  const scans: { kind: string; finishedAt?: string }[] = [
    { kind: 'import', finishedAt: '2026-12-23T10:04:00.000Z' },
  ];
  const time = () => new Date(clock).toISOString();
  const files = w.changed ?? ['apps/mobile/src/a.tsx'];
  const did: string[] = [];
  const lines: string[] = [];
  const states = new Map<string, State>();
  /** The first backup of each comparison */
  const compared: string[] = [];
  const version = (ref: string) =>
    ref.startsWith(OLD) || ref.startsWith('v0.4.0') ? '0.4.0' : '0.5.0';
  const git = (...args: string[]): string => {
    const [command, ...rest] = args;
    const last = rest.at(-1)!;
    if (command === 'status' || command === 'fetch') return '';
    if (command === 'rev-parse')
      return last === 'origin/live' ? live : last.includes('v0.4.0') ? OLD : NEW;
    if (command === 'merge-base') return last === 'origin/main' ? NEW : OLD;
    if (command === 'push') {
      live = last.split(':')[0]!;
      did.push(`live → ${version(live)}`);
      return '';
    }
    if (command === 'diff') {
      const since = Object.entries(w.changedSince ?? {}).find(([v]) =>
        args.join(' ').includes(`v${v}`),
      );
      return (since?.[1] ?? files).join('\n');
    }
    if (command === 'ls-tree')
      return ['0000_a.sql', ...files].filter((f) => f.endsWith('.sql')).join('\n');
    if (command === 'show') {
      if (last.endsWith('package.json')) return JSON.stringify({ version: version(last) });
      if (last.endsWith('Dockerfile')) return `ARG CARREL_VERSION=${version(last)}`;
      if (last.endsWith('app.config.ts')) return `const EAS_PROJECT_ID = '${'a'.repeat(36)}';`;
      if (last.endsWith('docker-compose.yml'))
        return `image: \${CARREL_IMAGE:-ghcr.io/oddrationale/carrel:${version(last)}} ${version(last) === '0.5.0' ? (w.compose ?? '') : ''}`;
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
      ...(w.built && v === '0.5.0' ? { version: w.built, apk: `carrel-${w.built}.apk` } : {}),
    },
  });
  const deps: LiveDeps = {
    git,
    admin: (async (name: string, ...options: string[]) => {
      if (w.down && !options.includes('--force')) throw new Error('Can’t reach <server>');
      if (name === 'check')
        return {
          status: { version: running, setupNeeded: w.unhealthy && did.includes('check:live') },
        };
      if (name === 'backups')
        return {
          items: [
            { status: 'running', createdAt: '2026-12-20T03:00:00.000Z' },
            {
              status: (backups > 0 || !w.ownBackupLater) && ownBackup-- > 0 ? 'running' : 'done',
              createdAt: time(),
            },
          ],
        };
      if (options.includes('--all')) return scans;
      if (name === 'jobs')
        return Array.from({ length: jobs > 0 ? jobs-- : 0 }, () => ({ kind: 'scan' }));
      did.push(name);
      if (name === 'backup') {
        clock += 1000;
        const createdAt = time();
        clock += 5000;
        backups++;
        if (w.scanDuringBackup?.includes(backups)) scans.push({ kind: 'scan', finishedAt: time() });
        return { backup: { createdAt }, file: `/private/${did.length}.dump` };
      }
      if (name !== 'deploy') throw new Error(name);
      clock += 40_000;
      if (w.scanBeforeDeploy?.includes(++deploys)) {
        scans.push({ kind: 'scan', finishedAt: time() });
        throw new Error('1 job is running (scan)');
      }
      w.down = false;
      running = w.wrongVersion ? running : version(live);
      return { status: { version: running } };
    }) as LiveDeps['admin'],
    async command(bin, ...args) {
      const line = [bin, ...args].join(' ');
      if (args.includes('verify')) return w.fails !== 'verify';
      const name = args.includes('release') ? 'update' : /rehearse|republish/.exec(line)![0];
      did.push(name);
      if (w.fails === name) return false;
      if (name === 'update') served = '0.5.0';
      if (name === 'republish') served = '0.4.0';
      return true;
    },
    async look() {
      if (w.moved) live = OLD;
      did.push('check:live');
      const ok = w.fails !== 'check:live';
      return { ok, failed: ok ? [] : (w.saw ?? ['ebook: Timeout 40000ms exceeded. (40.1 s)']) };
    },
    fetch: (async (url: string) => {
      const release = /download\/v([\d.]+)\/release\.json/.exec(url)?.[1];
      if (release) return Response.json(facts(release));
      if (url.includes('/token')) return Response.json({ token: 't' });
      if (url.includes('/manifests/'))
        return Response.json(
          { manifests: ['amd64', 'arm64'].map((architecture) => ({ platform: { architecture } })) },
          {
            headers: {
              'docker-content-digest':
                (url.endsWith('0.4.0') ? w.previousDigest : w.digest) ?? 'sha256:right',
            },
          },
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
    compare: (before) => {
      if (w.compareBreaks) throw new Error(w.compareBreaks);
      compared.push(before);
      return {
        migrations: { before: 1, after: w.wrongMigrations ? 0 : git('ls-tree').split('\n').length },
        tables: 3,
        rows: 100,
        differences: w.differences ?? [],
      };
    },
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
    compared,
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
    const { go, did, lines } = world({ runtime: 'b'.repeat(40), served: null });
    await go();
    expect(did).toEqual(ALL);
    expect(lines.at(-1)).toContain('carrel-0.5.0.apk');
  });
  it('updates an app that came with the version before and never had an update', async () => {
    const { go, did } = world({ served: null });
    await go();
    expect(did).toContain('update');
  });
  describe('with the APK of an earlier release', () => {
    const app = ['apps/mobile/src/a.tsx'];
    it.each<[string, boolean, World]>([
      ['the update from before is this app', false, { changed: ['README.md'] }],
      ['the app changed since the last update', true, {}],
      // Whoever installs the file gets nothing older than itself, and there is nothing newer yet.
      [
        'the last update is older than the file',
        true,
        { served: '0.3.0', changedSince: { '0.3.0': [], '0.4.0': app } },
      ],
      [
        'the last update is older than the file, and nothing changed',
        false,
        { served: '0.3.0', changedSince: { '0.3.0': [], '0.4.0': [] } },
      ],
      [
        'there was never an update, and the app changed after the file',
        true,
        { built: '0.3.9', served: null, changed: ['README.md'], changedSince: { '0.3.9': app } },
      ],
      [
        'there was never an update, and nothing changed',
        false,
        { built: '0.3.9', served: null, changed: ['README.md'] },
      ],
    ])('%s: update %j', async (_, updates, w) => {
      const { go, did } = world({ built: '0.4.0', ...w });
      await go();
      expect(did.includes('update')).toBe(updates);
    });
    it('updates the new app that people have to install, when it is older than the release', async () => {
      const w = { runtime: 'b'.repeat(40), served: null, built: '0.4.9' };
      const changed = world({ ...w, changedSince: { '0.4.9': app } });
      await changed.go();
      expect(changed.did).toContain('update');
      expect(changed.lines.at(-1)).toContain('carrel-0.4.9.apk');
      const same = world({ ...w, changedSince: { '0.4.9': [] } });
      await same.go();
      expect(same.did).not.toContain('update');
    });
  });
  it('waits for jobs', async () => {
    const { go, did, lines } = world({ jobs: 2 });
    await go();
    expect(lines.some((l) => l.includes('to finish (scan)'))).toBe(true);
    expect(did).toContain('deploy');
  });
  it('starts at any time of the day, once nothing runs', async () => {
    const { go, did, lines } = world({ ownBackup: 1 });
    await go();
    expect(lines.filter((l) => l.startsWith('Waiting'))).toEqual([
      'Waiting for a job to finish (backup)…',
    ]);
    expect(did).toEqual([...ALL, 'update']);
  });
  it('makes the first backup again when a job ran meanwhile, and gives up in the end', async () => {
    const { go, did, compared } = world({ scanDuringBackup: [1] });
    await go();
    expect(did).toEqual(['backup', ...ALL, 'update']);
    expect(compared).toEqual(['/private/2.dump']);
    const busy = world({ scanDuringBackup: [1, 2, 3, 4, 5] });
    await expect(busy.go()).rejects.toThrow('keeps being busy (scan). Nothing has changed');
    expect(new Set(busy.did)).toEqual(new Set(['backup']));
  });
  it('compares with a new backup when a job stopped the deploy', async () => {
    const { go, did, compared } = world({ scanBeforeDeploy: [1] });
    await expect(go()).rejects.toThrow('was in the way, run this again');
    did.length = 0;
    await go();
    expect(did).toEqual(['backup', 'deploy', 'backup', 'check:live', 'update']);
    expect(compared).toEqual(['/private/1.dump']);
  });
  it('waits for a backup that the server starts after the first one', async () => {
    const { go, did, lines } = world({ ownBackup: 2, ownBackupLater: true });
    await go();
    expect(lines.filter((l) => l.includes('finish a backup'))).toHaveLength(1);
    expect(did).toEqual([...ALL, 'update']);
    const stuck = world({ ownBackup: 1000, ownBackupLater: true });
    await expect(stuck.go()).rejects.toThrow('nothing was deployed');
    expect(stuck.did).toEqual(['backup']);
  });
  it('goes on when somebody read on and a book was added meanwhile, and says so', async () => {
    const { go, did, lines } = world({
      differences: [
        { table: 'progress', before: 9, after: 9, gone: 1, fresh: 1, missingKeys: 0 },
        { table: 'books', before: 9, after: 10, gone: 0, fresh: 1 },
      ],
      scanDuringBackup: [2],
    });
    await go();
    expect(did).toEqual([...ALL, 'update']);
    expect(lines).toContain(
      '  progress: 9 rows before, 9 after; 1 changed or gone, 1 changed or new',
    );
    expect(lines).toContain(
      '  books: 9 rows before, 10 after; 0 changed or gone, 1 changed or new',
    );
  });
  it('stops at what a scan changed during the release, and names the scan', async () => {
    const differences = [{ table: 'books', before: 9, after: 9, gone: 1, fresh: 1 }];
    const { go, did } = world({ differences, scanDuringBackup: [2] });
    await expect(go()).rejects.toThrow(/books: 9 rows.*\n.*worked on something meanwhile \(scan\)/);
    expect(did).not.toContain('update');
    // Without one, it doesn't guess. What ran before the release isn't mentioned either.
    await expect(world({ differences }).go()).rejects.toThrow(/^(?!.*meanwhile)/s);
  });
  it('rehearses a change of the database first, and stops if that goes wrong', async () => {
    const w = world({ changed: DATABASE, fails: 'rehearse' });
    await expect(w.go()).rejects.toThrow('Nothing has changed on the server');
    expect(w.did).toEqual(['backup', 'rehearse']);
    await expect(w.go({ accept: ['rehearsal'] })).rejects.toThrow('rehearsal failed');
    expect(w.did).not.toContain('deploy');
  });
  it.each([
    [{ digest: 'sha256:wrong' }, "isn't the one"],
    [{ compose: '${NEEDED:?set it}' }, 'NEEDED'],
  ] as [World, string][])('stops before anything happens: %j', async (w, why) => {
    const { go, did } = world(w);
    await expect(go()).rejects.toThrow(new RegExp(why));
    expect(did).toEqual([]);
  });
  it.each([
    [{ moved: true }, 'live branch moved'],
    [{ unhealthy: true }, "server isn't ready"],
    [{ fails: 'verify' }, 'fingerprint'],
    [{ wrongMigrations: true }, 'database has had'],
  ] as [World, string][])('withholds the update when %j', async (input, why) => {
    const w = world(input);
    await expect(w.go()).rejects.toThrow(why);
    expect(w.did).not.toContain('update');
  });
  it('does not blindly publish twice after an uncertain result', async () => {
    const w = world({ fails: 'update' });
    await expect(w.go()).rejects.toThrow('Expo');
    await expect(w.go()).rejects.toThrow('previous update');
    expect(w.did.filter((n) => n === 'update')).toHaveLength(1);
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
  it('says what failed when the look at the server did, and the way back', async () => {
    const w = world({ fails: 'check:live' });
    await expect(w.go()).rejects.toThrow(
      /failed:\n {2}ebook: Timeout 40000ms exceeded\. \(40\.1 s\)\n.*run this again.*\nNo app update was sent\. The way back: .*--back/,
    );
    expect(w.compared).toHaveLength(1);
    await expect(world({ fails: 'check:live', saw: [] }).go()).rejects.toThrow(
      'before it could say why',
    );
    await expect(
      world({ fails: 'check:live', changed: [...DATABASE, 'apps/mobile/src/a.tsx'] }).go(),
    ).rejects.toThrow('needs the database taken back too');
  });
  it('looks at the server while it compares, and says everything that is wrong at once', async () => {
    const differences = [{ table: 'books', before: 9, after: 8, gone: 1, fresh: 0 }];
    const w = world({ differences, fails: 'check:live' });
    const error = await w.go().then(
      () => '',
      (e: Error) => e.message,
    );
    expect(error).toMatch(/books: 9 rows before, 8 after[^]*ebook: Timeout/);
    expect(error.match(/The way back/g)).toHaveLength(1);
    expect(w.did).toEqual(ALL);
    // Neither is taken for done: both run again.
    w.fail();
    await expect(w.go()).rejects.toThrow('books: 9 rows before, 8 after');
    expect(w.did.slice(ALL.length)).toEqual(['backup', 'check:live']);
    expect(w.did).not.toContain('update');
  });
  it('doesn’t repeat what a tool said when the comparison breaks, as it can have rows in it', async () => {
    const w = world({ compareBreaks: 'psql: a private row' });
    await expect(w.go()).rejects.toThrow(/^Unexpected failure\.(?![^]*private row)/);
    expect(w.did).toEqual(ALL);
  });
  it('compares again, and looks again, when only the comparison failed', async () => {
    const differences = [{ table: 'books', before: 9, after: 8, gone: 1, fresh: 0 }];
    const w = world({ differences });
    await expect(w.go()).rejects.toThrow(/^Rows changed(?![^]*look at the live server failed)/);
    await w.go({ accept: ['books'] });
    expect(w.did.slice(ALL.length)).toEqual(['backup', 'check:live', 'update']);
  });
});

describe('going back', () => {
  it('runs the version before and gives phones their app back', async () => {
    const { go, did, served } = world();
    await go();
    did.length = 0;
    await go({ back: true });
    expect(did).toEqual(['backup', 'live → 0.4.0', 'deploy', 'check:live', 'republish']);
    expect(served()).toBe('0.4.0');
    // …and forward again.
    did.length = 0;
    await go();
    expect(did).toEqual([...ALL, 'update']);
  });
  it('does not start an older worker across 0018, even with overrides', async () => {
    const w = world({ changed: ['apps/server/drizzle/0018_people.sql'] });
    await w.go();
    w.did.length = 0;
    await expect(w.go({ back: true, accept: ['database', 'no_backup'] })).rejects.toThrow('0018');
    expect(w.did).toEqual([]);
  });
  it('checks the earlier image before moving back', async () => {
    const w = world({ previousDigest: 'wrong' });
    await w.go();
    w.did.length = 0;
    await expect(w.go({ back: true })).rejects.toThrow("isn't the one");
    expect(w.did).toEqual([]);
  });
  it('refuses when the database changed, until it is ready', async () => {
    const { go, did } = world({ changed: DATABASE });
    await go();
    did.length = 0;
    await expect(go({ back: true })).rejects.toThrow('0001');
    expect(did).toEqual([]);
    await go({ back: true, accept: ['database'] });
    expect(did).toContain('live → 0.4.0');
  });
  it('works when the new version doesn’t even start', async () => {
    const w = world();
    await w.go();
    w.down(true);
    w.did.length = 0;
    await expect(w.go({ back: true })).rejects.toThrow('no_backup');
    expect(w.did).toEqual([]);
    await w.go({ back: true, accept: ['no_backup'] });
    expect(w.did).toEqual(['live → 0.4.0', 'deploy', 'check:live', 'republish']);
  });
  it('finishes an interrupted way back instead of going further', async () => {
    const w = world();
    await w.go();
    w.did.length = 0;
    w.fail('check:live');
    await expect(w.go({ back: true })).rejects.toThrow(
      /ebook: Timeout[^]*0\.4\.0 again, but going back isn't finished/,
    );
    w.fail();
    await w.go({ back: true });
    expect(w.did.slice(-2)).toEqual(['check:live', 'republish']);
    expect(w.did.filter((d) => d.startsWith('live'))).toEqual(['live → 0.4.0']);
    w.did.length = 0;
    await w.go({ back: true });
    expect(w.did).toEqual([]);
  });
});

it('reads its options', () => {
  expect(parseOptions(['--', '--back', '--accept=books,settings'])).toEqual({
    dryRun: false,
    back: true,
    accept: ['books', 'settings'],
  });
  expect(parseOptions(['--force'])).toBeNull();
  expect(parseOptions(['--back=main'])).toBeNull();
});

it('keeps other checkouts out and releases the lock on failure', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'release-'));
  try {
    await expect(
      withReleaseLock(dir, async () => {
        await expect(withReleaseLock(dir, async () => {})).rejects.toThrow('Another release');
        throw new Error('interrupted');
      }),
    ).rejects.toThrow('interrupted');
    await withReleaseLock(dir, async () => {});
    await withReleaseLock(join(dir, 'fresh', 'config'), async () => {});
  } finally {
    rmSync(dir, { recursive: true });
  }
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
