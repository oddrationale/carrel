/**
 * Three people with a full library each, private, using their own: everything works for each of them, nobody
 * else sees, hears or loses anything, and the answers are as if the other two had nothing.
 * (access-three.test.ts has what they get of one another's.)
 *
 * After everything that changes something, all three libraries are made again, some hundred times for each person. So
 * the owner (access-own.test.ts) and a member (access-own-member.test.ts) have a file each, which run side by side.
 */
import { beforeEach, describe, expect, it } from 'vite-plus/test';
import { samplesOf } from './access-samples.js';
import {
  ask,
  connectAs,
  deleteOthers,
  everything,
  expectNothingOf,
  forTheServer,
  hearing,
  NAMES,
  resetWithThree,
  routes,
  sampleOf,
  tokenOf,
  tools,
  useAgreed,
  world,
} from './access-world.js';

/** (The other two are alike.) */
export const usesTheirOwn = (name: 'owner' | 'third') =>
  describe(`${name}, using their own library`, () => {
    beforeEach(resetWithThree);

    // (Each half is every other request. They don't build on one another: each starts with the libraries as they were.)
    it.each(['one half', 'the other half'])(
      'can do everything with it, and nobody else sees, hears or loses anything but what is shared: %s',
      async (half) => {
        // (The admin hears of a deleted account. people.test.ts has that.)
        const these = routes
          .filter((r) => r.key !== 'DELETE /me')
          .filter((_, i) => (i % 2 === 0) === (half === 'one half'));
        const heard = await hearing(name, async (during) => {
          for (const r of these) {
            const { p, l, marks } = world(name);
            const before = await everything(p.id);
            const s = sampleOf(r, l, await tokenOf(p), name);
            const a = await during(() => ask(r, s, { bearer: p.session }));
            if (name !== 'owner' && forTheServer(r.needs)) {
              expect(a.status, r.key).toBe(403);
              continue;
            }
            if (s.owner) expect(a.status, r.key).toBe(s.owner);
            else expect(a.status, `${r.key}: ${a.text}`).toBeLessThan(300);
            for (const path of s.also ?? []) {
              const more = await ask(r, { ...s, path }, { bearer: p.session });
              expect(more.text, path).toContain(l.mark);
              expectNothingOf(before, more.text, path, { marks, me: p.id });
            }
            if (!forTheServer(r.needs)) expectNothingOf(before, a.text, r.key, { marks, me: p.id });
            if (r.method === 'GET') continue;
            if (!forTheServer(r.needs)) expect(await everything(p.id), r.key).toEqual(before);
            await resetWithThree();
          }
        });
        // (The one time a book is shared with them, the others hear it.)
        const shares = these.some((r) => r.key === 'PUT /books/sharing');
        for (const n of NAMES)
          if (n === name) expect(heard[n].length, n).toBeGreaterThan(7);
          else
            expect(
              heard[n].map((e) => (e.data as any).reason),
              n,
            ).toEqual(shares ? ['book_shared'] : []);
      },
    );

    it('can do everything with it through an agent', async () => {
      const heard = await hearing(name, async (during) => {
        // (`world` may be another at each step, but has the same samples.)
        const all = (await tools()).flatMap(({ name: tool, needs }) =>
          samplesOf(tool, world(name).l).map((_, i) => ({ tool, needs, i })),
        );
        for (const { tool, needs, i } of all) {
          const { p, l, marks } = world(name);
          const before = await everything(p.id);
          const client = await connectAs(p.writeToken);
          const s = samplesOf(tool, l)[i]!;
          const a = await during(() => useAgreed(client, tool, s.args));
          const server = forTheServer(needs) || !!s.server;
          const refused = s.own === 'error' || (name !== 'owner' && server);
          expect(a.isError, `${s.what}: ${a.text}`).toBe(refused);
          if (server) {
            if (!refused) await resetWithThree();
            continue;
          }
          expectNothingOf(before, a.text, s.what, { marks, me: p.id });
          expect(await everything(p.id), s.what).toEqual(before);
          if (needs.token === 'write') await resetWithThree();
        }
      });
      for (const n of NAMES)
        if (n === name) expect(heard[n].length, n).toBeGreaterThan(10);
        // (But for the one time a book is shared with them.)
        else
          expect(
            heard[n].map((e) => (e.data as any).reason),
            n,
          ).toEqual(['book_shared']);
    });

    it('gets the same answers when the others’ things are deleted: counts, order and settings too', async () => {
      const { p, l } = world(name);
      const token = await tokenOf(p);
      const urls = routes
        .filter((r) => r.method === 'GET' && !forTheServer(r.needs))
        .filter((r) => !['GET /events', 'GET /skills.zip', 'GET /oauth/request'].includes(r.key))
        .flatMap((r) => {
          const s = sampleOf(r, l, token, name);
          return [s.path, ...(s.also ?? [])].map((path) => ({ r, s: { ...s, path } }));
        });
      expect(urls.length).toBeGreaterThan(40);
      const reads = (await tools())
        .filter((t) => t.needs.token === 'read' && !forTheServer(t.needs))
        // (Links have the time in them.)
        .filter((t) => t.name !== 'get_download_links')
        .flatMap((t) => samplesOf(t.name, l).map((s) => ({ ...s, name: t.name })))
        .filter((s) => !s.server);
      expect(reads.length).toBeGreaterThan(10);
      const client = await connectAs(p.readToken);
      const all = async () => {
        const out: Record<string, string> = {};
        for (const { r, s } of urls) {
          const a = await ask(r, s, { bearer: p.session });
          expect(a.status, `${s.path}: ${a.text}`).toBe(s.owner ?? 200);
          // A device's last use and the presence of another account can legitimately change.
          if (r.key === 'GET /library/home') {
            out[s.path] = JSON.stringify({ ...JSON.parse(a.text), hasOtherPeople: undefined });
          } else {
            out[s.path] = a.text.replace(/"lastUsedAt":"[^"]+"/g, '');
          }
        }
        for (const t of reads) {
          const a = await useAgreed(client, t.name, t.args);
          expect(a.isError, `${t.what}: ${a.text}`).toBe(false);
          out[t.what] = a.text;
        }
        return out;
      };
      const among = await all();
      await deleteOthers(p);
      // Really: nothing is left of anyone else's.
      const left = Object.entries(await everything(p.id)).filter(([, rows]) => rows !== '[]');
      expect(left.map(([t]) => t)).toEqual([]);
      expect(await all()).toEqual(among);
    });
  });
