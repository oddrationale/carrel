import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vite-plus/test';
import type { ReleaseFacts } from '../src/release/publish.js';
import { CERTIFICATE, NEW_APP, reusable, type ReuseDeps } from '../src/release/reuse.js';

const COMMIT = 'c'.repeat(40);
const SAME = 'f'.repeat(40);
const FILE = Buffer.from('the app');
const sha256 = (b: Buffer) => createHash('sha256').update(b).digest('hex');

interface World {
  /** The latest release, and what its release.json says about the app */
  latest?: string;
  release?: object;
  facts?: object;
  android?: Partial<ReleaseFacts['android']>;
  file?: Buffer;
  inside?: Partial<ReturnType<ReuseDeps['look']>>;
  labels?: string[];
  pulls?: object[];
  /** The app's API level, and the lowest one that this server takes */
  has?: string;
  wants?: string;
  fingerprint?: string;
  /** The release that was found before, when it is looked at once more */
  picked?: string;
  fails?: 'latest' | 'release.json' | 'apk' | 'pulls' | 'look' | 'git';
}

function reuse(w: World = {}) {
  const latest = w.latest ?? '0.6.0';
  const asked: string[] = [];
  const fail = (what: World['fails']) => {
    if (w.fails === what) throw new Error('GitHub answered 502');
  };
  const deps: ReuseDeps = {
    gh: {
      api: (async (_: string, path: string) => {
        if (path === '/releases/latest') {
          fail('latest');
          return { tag_name: `v${latest}`, draft: false, prerelease: false, ...w.release };
        }
        if (path === '/releases/tags/v0.6.0')
          return { tag_name: 'v0.6.0', draft: false, prerelease: false, ...w.release };
        expect(path).toBe(`/commits/${COMMIT}/pulls?per_page=100`);
        fail('pulls');
        return (
          w.pulls ?? [
            { merge_commit_sha: COMMIT, labels: (w.labels ?? []).map((name) => ({ name })) },
            { merge_commit_sha: 'another', labels: [{ name: NEW_APP }] },
          ]
        );
      }) as ReuseDeps['gh']['api'],
    },
    asset: async (tag, name) => {
      asked.push(`${tag}/${name}`);
      fail(name === 'release.json' ? name : 'apk');
      if (name !== 'release.json') return w.file ?? FILE;
      const android = {
        version: '0.5.1',
        runtimeVersion: SAME,
        versionCode: 501,
        apk: 'carrel-0.5.1.apk',
        sha256: sha256(FILE),
        ...w.android,
      };
      return Buffer.from(JSON.stringify({ version: tag.slice(1), android, ...w.facts }));
    },
    git: (_, ref) => {
      fail('git');
      return ref!.startsWith(COMMIT)
        ? (w.wants ?? 'export const API_LEVEL = 9;\nexport const MIN_APP_API_LEVEL = 8;\n')
        : (w.has ?? 'export const API_LEVEL = 8;\nexport const MIN_APP_API_LEVEL = 1;\n');
    },
    look: () => {
      fail('look');
      return { fingerprint: SAME, versionCode: 501, certificates: [CERTIFICATE], ...w.inside };
    },
  };
  const release = { version: '0.7.0', commit: COMMIT };
  return { asked, app: reusable(deps, release, w.fingerprint ?? SAME, w.picked) };
}

describe('offering the app of the release before again', () => {
  it('takes the file from the latest release, whatever version it was built for', async () => {
    const { app, asked } = reuse();
    expect(await app).toEqual({
      from: '0.6.0',
      name: 'carrel-0.5.1.apk',
      apk: FILE,
      android: { version: '0.5.1', runtimeVersion: SAME, versionCode: 501 },
    });
    expect(asked).toEqual(['v0.6.0/release.json', 'v0.6.0/carrel-0.5.1.apk']);
  });
  it('looks at the same release again, also when another was published meanwhile', async () => {
    const { app, asked } = reuse({ picked: '0.6.0', latest: '0.6.9' });
    expect(await app).toMatchObject({ from: '0.6.0', name: 'carrel-0.5.1.apk' });
    expect(asked).toEqual(['v0.6.0/release.json', 'v0.6.0/carrel-0.5.1.apk']);
    const other = { picked: '0.6.0', release: { tag_name: 'v0.5.1' } };
    await expect(reuse(other).app).rejects.toThrow('gave 0.5.1 for 0.6.0');
  });
  it('knows that up to 0.5.1 a release has its own', async () => {
    const own = { version: undefined, apk: 'carrel-0.5.1.apk' };
    expect(await reuse({ latest: '0.5.1', android: own }).app).toMatchObject({
      from: '0.5.1',
      android: { version: '0.5.1' },
    });
    const before = { version: undefined, apk: 'carrel-0.5.0.apk' };
    await expect(reuse({ latest: '0.5.0', android: before }).app).rejects.toThrow(
      'too old to give',
    );
  });

  it.each<[string, World]>([
    ['native part changed', { fingerprint: 'a'.repeat(40) }],
    ['no fingerprint', { fingerprint: '' }],
    ['asked for a new app', { labels: ['autorelease: tagged', NEW_APP] }],
    ['0 release pull requests', { pulls: [] }],
    ['wants API level 9', { wants: 'export const MIN_APP_API_LEVEL = 9;\n' }],
    ['no MIN_APP_API_LEVEL', { wants: '' }],
    ['no API_LEVEL', { has: 'export const MIN_APP_API_LEVEL = 9;\n' }],
    ['is no version', { release: { draft: true } }],
    ['is no version', { release: { prerelease: true } }],
    ['is no version', { latest: 'librarian-parked' }],
    ['isn’t before this one', { latest: '0.7.0' }],
    ['isn’t before this one', { latest: '0.10.0' }],
    ['is for 0.5.9', { facts: { version: '0.5.9' } }],
    ['too old to give', { android: { version: '0.4.0', apk: 'carrel-0.4.0.apk' } }],
    ['says it is from 0.6.1', { android: { version: '0.6.1', apk: 'carrel-0.6.1.apk' } }],
    ['no app that says', { android: { apk: 'carrel-0.6.0.apk' } }],
    ['no app that says', { android: { version: '../x', apk: 'carrel-../x.apk' } }],
    ['isn’t the file', { file: Buffer.from('another app') }],
    ['another fingerprint inside', { inside: { fingerprint: 'a'.repeat(40) } }],
    ['another version code', { inside: { versionCode: 502 } }],
    ['isn’t signed', { inside: { certificates: ['a'.repeat(64)] } }],
    ['isn’t signed', { inside: { certificates: [] } }],
    ['isn’t signed', { inside: { certificates: [CERTIFICATE, 'a'.repeat(64)] } }],
    ...(['latest', 'release.json', 'apk', 'pulls', 'look', 'git'] as const).map(
      (fails): [string, World] => ['502', { fails }],
    ),
  ])('builds a new one: %s (%j)', async (why, w) => {
    await expect(reuse(w).app).rejects.toThrow(why.replaceAll('’', "'"));
  });
});
