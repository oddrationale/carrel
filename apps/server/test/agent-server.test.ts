/**
 * The people on the server and its source folders, through an agent of whoever runs it.
 * (That nobody else is offered these tools: access.test.ts and access-declared.test.ts.)
 */
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vite-plus/test';
import { runScan } from '../src/worker/index.js';
import {
  agentAgrees,
  agentSays,
  asOther,
  asOwner,
  codeIn,
  connectAs,
  ctx,
  everyRow,
  ids,
  other,
  owner,
  reset,
  startWorld,
  stopWorld,
  third,
  use,
} from './access-world.js';
import { MARK } from './full-library.js';
import { epub } from './make-epub.js';
import { system } from './people.js';

beforeAll(() => startWorld('agent_server'));
afterAll(stopWorld);

const dir = (...p: string[]) => path.join(ctx.config.sourcesDir, ...p);
beforeEach(async () => {
  await reset();
  await ctx.sql`delete from sources`;
  await ctx.sql`delete from source_files`;
  rmSync(ctx.config.sourcesDir, { recursive: true, force: true });
  for (const d of ['pip/novels', 'mine']) mkdirSync(dir(d), { recursive: true });
});

const says = (tool: string, args: Record<string, unknown> = {}) => agentSays(owner, tool, args);
const agreed = (tool: string, args: Record<string, unknown>) => agentAgrees(owner, tool, args);
const rows = async () => {
  const { access_tokens: _a, sessions: _s, ...all } = await everyRow();
  return all;
};
/** What the agent is told instead. Nothing changes. */
async function refused(tool: string, args: Record<string, unknown>): Promise<string> {
  const before = await rows();
  const a = await use(await connectAs(owner.writeToken), tool, args);
  expect(a.isError, a.text).toBe(true);
  expect(await rows()).toEqual(before);
  return a.text;
}
const changes = async () => (await asOwner('GET', '/access-tokens/activity')).items;
const people = async () => (await asOwner('GET', '/people')).people as any[];
const sources = async () => (await asOwner('GET', '/sources')) as any[];
const watch = (at: string, personId?: string) =>
  asOwner('POST', '/sources', { path: at, ...(personId ? { personId } : {}) });

describe('people', () => {
  it('are listed without their addresses, but for two with one name', async () => {
    const text = await says('list_people');
    expect(text).toMatch(/^3 people:\n- “Ishmael” · the user, who runs this server · last here 20/);
    expect(text).toContain(`person_id: ${ids.other}`);
    expect(text).not.toContain('@');
    await ctx.sql`update users set name = 'Pip' where id = ${ids.third}::uuid`;
    const [a, b] = await ctx.sql`select email from users where name = 'Pip' order by created_at`;
    const twice = await says('list_people');
    expect(twice).toContain(`“Pip” (${a!.email})`);
    expect(twice).toContain(`“Pip” (${b!.email})`);
    expect(await refused('remove_person', { person_id: ids.third })).toContain(
      `“Pip” (${b!.email}) is removed`,
    );
    await ctx.sql`update users set name = 'Daggoo' where id = ${ids.third}::uuid`;
  });

  it('are removed after a yes, and it’s said how to bring them back', async () => {
    await watch('pip', ids.other);
    const ask = await refused('remove_person', { person_id: ids.other });
    for (const s of [
      '“Pip” is removed from this server',
      'stops looking for new books for them in “pip”',
      '30 days to bring them back, in Settings, People',
      'deleted for good. Books they shared stay shared and become yours',
    ])
      expect(ask).toContain(s);
    // The code is for this person only.
    const code = codeIn(ask);
    expect(await refused('remove_person', { person_id: ids.third, code })).toContain('“Daggoo”');

    const done = await says('remove_person', { person_id: ids.other, code });
    const gone = (await people()).find((p) => p.id === ids.other);
    const until = gone.keptUntil.slice(0, 10);
    expect(done).toBe(
      `Removed “Pip”. To undo it, the user can bring them back in Settings, People, until ${until}.`,
    );
    expect((await changes())[0].summary).toBe(
      `Removed “Pip” from this server. To undo it, bring them back in Settings, People, until ${until}`,
    );
    await expect(asOther('GET', '/books')).rejects.toThrow('401');
    expect(await says('list_people')).toMatch(
      /Removed:\n- “Pip” · the user can bring them back until 20/,
    );
    expect(await says('list_source_folders')).toContain('paused, because they were removed');

    // Again changes nothing: they have as long as they had.
    expect(await says('remove_person', { person_id: ids.other, code })).toMatch(/removed already/);
    expect((await people()).find((p) => p.id === ids.other).keptUntil).toBe(gone.keptUntil);
    await asOwner('POST', `/people/${ids.other}/restore`);
    expect((await people()).find((p) => p.id === ids.other)).not.toHaveProperty('removedAt');
  });

  it('are asked about again when a folder of theirs came along', async () => {
    const code = codeIn(await refused('remove_person', { person_id: ids.other }));
    await watch('pip', ids.other);
    expect(await refused('remove_person', { person_id: ids.other, code })).toMatch(
      /different by now/,
    );
  });

  it('stay when they run the server, or aren’t there', async () => {
    expect(await refused('remove_person', { person_id: ids.owner })).toMatch(/can’t be removed/);
    expect(
      await refused('remove_person', { person_id: '00000000-0000-4000-8000-000000000000' }),
    ).toMatch(/^Nobody here/);
  });
});

describe('source folders', () => {
  it('can be looked through, only inside the sources folder', async () => {
    expect(await says('list_source_folders')).toMatch(/^Carrel looks in no folders yet/);
    expect(await says('list_source_folders', { look_in: '.' })).toBe(
      'In the whole sources folder: 2 folders\n- “mine”\n- “pip”',
    );
    expect(await says('list_source_folders', { look_in: 'pip' })).toBe(
      'In “pip”: 1 folder\n- “pip/novels”',
    );
    for (const look_in of ['..', '/etc', 'nowhere'])
      await refused('list_source_folders', { look_in });
    for (const at of ['..', '/etc', 'nowhere']) await refused('add_source_folder', { path: at });
  });

  it('are watched after a yes, for the user or someone else', async () => {
    const ask = await refused('add_source_folder', { path: 'mine' });
    expect(ask).toContain(
      'looks for books in “mine”, now and from now on, and copies them into your',
    );
    expect(ask).toContain('everyone on this server can see and download it');
    // The code is for this folder and this person.
    const code = codeIn(ask);
    await refused('add_source_folder', { path: 'pip', code });
    await refused('add_source_folder', { path: 'mine', person_id: ids.other, code });

    writeFileSync(dir('mine/sea.epub'), epub('The Sea', 'A. Sailor', ['One.']));
    const done = await says('add_source_folder', { path: 'mine', code });
    const [s] = await sources();
    expect(done).toContain(`Watching the folder “mine” (source_id: ${s.id})`);
    expect(done).toMatch(/job_id: /);
    expect(s).toMatchObject({ path: 'mine', person: { id: ids.owner } });
    expect((await changes())[0].summary).toBe('Started watching the folder “mine” (“mine”)');
    expect(await runScan(system(ctx), null, s.id)).toMatchObject({ imported: 1 });
    expect(await says('list_source_folders')).toMatch(
      /^1 folder:\n- “mine” · “mine” · 1 book · last checked 20/,
    );

    await agreed('add_source_folder', { path: 'pip', name: 'For Pip', person_id: ids.other });
    expect((await sources())[1]).toMatchObject({ label: 'For Pip', person: { id: ids.other } });
    expect((await changes())[0].summary).toBe(
      'Started watching the folder “For Pip” (“pip”) for “Pip”',
    );
    expect(await refused('add_source_folder', { path: 'pip' })).toMatch(/already a source/);
    expect(await refused('add_source_folder', { path: 'pip/novels' })).toMatch(/overlaps/);
    expect(
      await refused('add_source_folder', {
        path: 'mine',
        person_id: '00000000-0000-4000-8000-000000000000',
      }),
    ).toMatch(/^Nobody here/);
  });

  it('are let go of, with a question when they are someone else’s', async () => {
    const mine = await watch('mine');
    const theirs = await watch('pip', ids.other);
    expect(await says('remove_source_folder', { source_id: mine.id })).toBe(
      'Stopped watching the folder “mine” (“mine”). Books already in the library stay there.',
    );
    const ask = await refused('remove_source_folder', { source_id: theirs.id });
    expect(ask).toContain('new books in “pip” (“pip”), which go to “Pip”');
    await says('remove_source_folder', { source_id: theirs.id, code: codeIn(ask) });
    expect(await sources()).toEqual([]);
    expect((await changes())[0].summary).toBe(
      'Stopped watching the folder “pip” (“pip”), whose books went to “Pip”',
    );
    expect(await refused('remove_source_folder', { source_id: theirs.id })).toMatch(/not found/);
  });

  it('are scanned one at a time too', async () => {
    const s = await watch('mine');
    await ctx.sql`delete from jobs`;
    await says('scan_library', { source_id: s.id });
    const jobs = await ctx.sql`select payload->>'sourceId' as id from jobs`;
    expect(jobs.map((j) => j.id)).toEqual([s.id]);
  });
});

it('nobody else’s agent can look or change anything here', async () => {
  const before = await rows();
  for (const p of [other, third])
    for (const [tool, args] of [
      ['list_people', {}],
      ['remove_person', { person_id: ids.owner }],
      ['list_source_folders', { look_in: '.' }],
      ['add_source_folder', { path: 'mine' }],
    ] as const) {
      const a = await use(await connectAs(p.writeToken), tool, args);
      expect(a.isError, tool).toBe(true);
      expect(a.text).not.toContain(MARK);
      expect(codeIn(a.text) ?? '', tool).toBe('');
    }
  expect(await rows()).toEqual(before);
});
