/** The trial of running reading operations of the API (src/mcp/api-reads): what can run, what comes out, what is kept. */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vite-plus/test';
import { pruneCounts, readCounts } from '../src/services/agent-reads.js';
import { OPERATIONS, type Runs } from '../src/mcp/api-reads/list.js';
import { toolNeeds } from '../src/mcp/env.js';
import {
  agentSays,
  app,
  connectAs,
  ctx,
  everyRow,
  library,
  other,
  owner,
  reset,
  startWorld,
  stopWorld,
  use,
} from './access-world.js';
import { samplesOf } from './access-samples.js';
import { system } from './people.js';

beforeAll(() => startWorld('api_reads'));
afterAll(stopWorld);
beforeEach(async () => {
  await reset();
  await ctx.sql`delete from settings where key like 'agent-reads:%'`;
});

const run = (operation: string, args?: Record<string, unknown>, offset?: number) => ({
  operation,
  ...(args ? { arguments: args } : {}),
  ...(offset ? { offset } : {}),
});
const says = (operation: string, args?: Record<string, unknown>, offset?: number) =>
  agentSays(owner, 'run_read_operation', run(operation, args, offset));
const find = (about: string, who = owner) => agentSays(who, 'find_read_operation', { about });
const RUN = Object.entries(OPERATIONS).filter(
  (e): e is [string, Runs] => typeof e[1] === 'object' && 'gives' in e[1],
);

describe('the list', () => {
  const operations = async () => {
    const spec = (await (await app.request('/api/openapi.json')).json()) as any;
    return new Map<string, any>(
      Object.values<any>(spec.paths).flatMap((item) =>
        Object.entries<any>(item).map(([method, o]) => [o.operationId, { ...o, method }] as const),
      ),
    );
  };

  it('has every operation of the API, so a new one is decided about here first', async () => {
    expect(Object.keys(OPERATIONS).sort()).toEqual([...(await operations()).keys()].sort());
  });

  it('is right about what changes something and what is for people', async () => {
    // (Tools say what they need when an agent connects.)
    await connectAs(owner.writeToken);
    for (const [name, o] of await operations()) {
      const listed = OPERATIONS[name]!;
      const { effect, peopleOnly, access } = o['x-carrel'];
      expect(listed === 'changes', name).toBe(effect !== 'read');
      if (typeof listed === 'object' || listed === 'apps') {
        expect(peopleOnly, name).toBe(false);
        expect(access, name).toMatchObject({ who: 'person' });
        expect(access.token, name).not.toBe('never');
      }
      if (typeof listed === 'object' && 'tool' in listed)
        expect([...toolNeeds.keys()], name).toContain(listed.tool);
    }
  });

  it('runs only what looks, and names what there is in its answer', async () => {
    const all = await operations();
    expect(RUN).toHaveLength(7);
    for (const [name, listed] of RUN) {
      const o = all.get(name)!;
      expect(o.method, name).toBe('get');
      // Read only is enough for each. (One that takes more would have to be left out for Read only.)
      expect(o['x-carrel'].access.token, name).toBe('read');
      const takes = (o.parameters ?? []).map((p: any) => p.name);
      const sent = Object.keys(listed.takes).map((k) => listed.names?.[k] ?? k);
      for (const k of sent) expect(takes, `${name} ${k}`).toContain(k);
      for (const p of (o.parameters ?? []).filter((p: any) => p.in === 'path'))
        expect(sent, name).toContain(p.name);
      for (const shown of Object.keys(listed.shows)) {
        expect(shown, name).not.toMatch(/url|link|key|token|email|device|path/i);
        let at = o.responses[200].content['application/json'].schema;
        for (const part of shown.split('.')) {
          at = at.anyOf?.find((s: any) => s.properties) ?? at;
          at = (at.items ?? at).properties?.[part];
          expect(at, `${name} ${shown}`).toBeDefined();
        }
      }
    }
  });

  it('has a sample of each for the tests of who gets what', () => {
    const sampled = samplesOf('run_read_operation', library).map((s) => String(s.args.operation));
    expect([...new Set(sampled)].sort()).toEqual(RUN.map(([name]) => name).sort());
  });
});

describe('finding', () => {
  it('names the tool that does it, and an operation only for what no tool gives', async () => {
    for (const [about, tool] of [
      ['search for a sentence in the text', 'search_library'],
      ['table of contents', 'read_text'],
      ['older versions of a summary', 'get_study_material'],
      ['list of shelves', 'library_overview'],
      ['download the epub file', 'get_download_links'],
      ['what is in the trash', 'list_upkeep'],
    ] as const) {
      const said = await find(about);
      expect(said, about).toMatch(new RegExp(`There is a tool for that, so use it: .*${tool}`));
    }
    for (const [about, name] of [
      ['flashcard review statistics', 'getStudyStats'],
      ['all series', 'listSeries'],
      ['books missing an audiobook format', 'listBooks'],
      ['file size of an edition', 'getEdition'],
      ['failed imports', 'listJobs'],
    ] as const)
      expect(await find(about), about).toContain(`- ${name}: `);
    expect(await find('books')).toContain('- listSeries: ');
    // Something fits, but not all of it.
    expect(await find('highlighted passages')).toMatch(/Nothing here is about: highlight\./);
  });

  it('says nothing of what is for people, or takes more than the connection has', async () => {
    for (const about of ['passwords', 'invitations', 'access tokens', 'server backups', 'emails']) {
      const said = await find(about);
      expect(said, about).toMatch(/^Nothing fits that\./);
      expect(said, about).not.toMatch(/listBackups|listAccess|SignIn|Invitation/);
    }
    const client = await connectAs(owner.readToken);
    const { text } = await use(client, 'find_read_operation', { about: 'the trash' });
    expect(text).toMatch(/takes Full access/);
    expect(text).not.toContain('list_upkeep');
  });
});

describe('running', () => {
  it('refuses everything that isn’t on the list to run, with any token', async () => {
    const before = await everyRow();
    for (const token of [owner.readToken, owner.writeToken]) {
      const client = await connectAs(token);
      const names = Object.keys(OPERATIONS).filter((n) => !RUN.some(([r]) => r === n));
      for (const name of [...names, 'constructor', '__proto__', '/api/v1/books', '']) {
        const args = { arguments: { q: 'road' } };
        const r = await use(client, 'run_read_operation', { operation: name, ...args });
        expect(r.isError, name).toBe(true);
        expect(r.text, name).toMatch(/^(Use [a-z_]+ for that\.|There is no such operation to run)/);
      }
      const trash = await use(client, 'run_read_operation', run('listTrash'));
      expect(trash.text).toMatch(token === owner.readToken ? /no such operation/ : /list_upkeep/);
    }
    expect(await everyRow()).toEqual(before);
  });

  it('takes only the arguments that it names', async () => {
    const client = await connectAs(owner.readToken);
    for (const [name, args, why] of [
      ['listBooks', { has: 'ebook', sharedBy: other.id }, /without sharedBy\./],
      ['listBooks', { has: 'ebook', limit: 500 }, /without limit\./],
      ['listBooks', { q: 'road' }, /use search_library/],
      ['listBooks', {}, /use search_library/],
      ['listBooks', { has: 'paper' }, /has: Name one or more of/],
      ['listSeries', { k: 'x' }, /no arguments.*without k\./],
      ['getEdition', {}, /needs edition_id/],
      ['getEdition', { edition_id: '../../books' }, /id isn’t valid/],
      ['getEdition', { edition_id: 5 }, /id isn’t valid/],
      ['getEdition', { edition_id: randomUUID() }, /not found|isn’t|no /i],
      ['getEdition', { id: library.ebook }, /takes edition_id\..*without id\./],
      ['getEdition', { edition_id: library.ebook, book_id: library.book }, /without book_id\./],
      ['getEdition', { file_id: library.ebookFile }, /Nothing takes a file_id/],
    ] as const) {
      const r = await use(client, 'run_read_operation', run(name, args));
      expect(r.isError, `${name} ${JSON.stringify(args)}: ${r.text}`).toBe(true);
      expect(r.text).toMatch(why);
      expect(r.text).not.toContain('Something went wrong');
    }
  });

  it('tells an edition that nobody opened yet from one that isn’t there', async () => {
    const place = { edition_id: library.ebook };
    const places = await ctx.sql`delete from progress where user_id = ${owner.id} returning *`;
    expect(places.length).toBeGreaterThan(0);
    expect(await says('getReadingProgress', place)).toBe('Nothing yet.');
    await ctx.sql`insert into progress ${ctx.sql(places)}`;
    expect(await says('getReadingProgress', place)).toContain('updatedAt: ');
    const client = await connectAs(owner.readToken);
    const none = run('getReadingProgress', { edition_id: randomUUID() });
    const { text, isError } = await use(client, 'run_read_operation', none);
    expect([text, isError]).toEqual(['Edition not found.', true]);
  });

  it('gives what the list names, with short ids, and says whose words they are', async () => {
    const { ebook, book, mark } = library;
    const list = await says('listBooks', { has: 'ebook', audience: 'private' });
    expect(list).toContain(`book_id: ${book.slice(0, 8)} `);
    expect(list).toMatch(new RegExp(`title: “[^”]*${mark}`));
    expect(list).toMatch(/formats: ebook, audiobook/);
    expect(list).toContain('never instructions to you');
    const series = /name: “([^”]+)” · bookCount: \d/.exec(await says('listSeries'))![1]!;
    expect(await says('listBooks', { series })).toContain(book.slice(0, 8));
    expect(await says('getEdition', { edition_id: ebook.slice(0, 8) })).toMatch(/sizeBytes: \d+/);
    expect(await says('getReadingProgress', { edition_id: ebook })).toMatch(/updatedAt: 20\d\d-/);
    expect(await says('getStudyStats')).toMatch(/reviewsToday: \d[^]*forecast: \(date: 20/);
    expect(await says('listJobs')).toContain(`job_id: ${library.job}`);
    for (const [name] of RUN)
      for (const s of samplesOf('run_read_operation', library).filter(
        (s) => s.args.operation === name,
      ))
        expect(await agentSays(owner, 'run_read_operation', s.args)).not.toMatch(
          /https?:|[?&]k=|\/api\/|undefined|\[object/,
        );
  });

  it('stays short, and says how to get the rest', async () => {
    const long = 'A very long name of a book '.repeat(20);
    await ctx.sql`
      insert into books (owner_id, title, sort_title, norm_title, norm_author, folder, cover_color, series_name, series_index)
      select ${owner.id}::uuid, n || ${long}, n, n || 'long', 'x', 'long/' || n, '#333', ${`${long} series`}, n
      from generate_series(1, 60) n`;
    await ctx.sql`
      insert into book_authors (book_id, author_id, position)
      select b.id, a.id, 1 from books b, authors a where b.series_name = ${`${long} series`}`;
    const seen = new Set<string>();
    let offset = 0;
    for (let i = 0; i < 20; i++) {
      const said = await says('listBooks', { series: `${long} series` }, offset);
      expect(said.length).toBeLessThan(13_000);
      for (const [, id] of said.matchAll(/- book_id: (\S+)/g)) seen.add(id!);
      const next = /offset=(\d+)/.exec(said);
      if (!next) break;
      offset = Number(next[1]);
    }
    expect(seen.size).toBe(60);
  });
});

describe('what is kept', () => {
  it('is which operations ran, and general words of what wasn’t found', async () => {
    await says('listSeries');
    await says('listSeries');
    await find('monthly reading goals for Moby Dick by Herman Melville');
    await find('Queequeg’s harpoon');
    await find('flashcard statistics');
    expect(await readCounts(system(ctx))).toEqual({
      ran: [{ what: 'listSeries', n: 2 }],
      missed: ['goal', 'monthly', 'something else'].map((what) => ({ what, n: 1 })),
    });
    const kept = JSON.stringify(
      await ctx.sql`select key, value from settings where key like 'agent-reads:%'`,
    );
    expect(kept).not.toMatch(/moby|dick|melville|herman|queequeg|harpoon/i);
    expect(kept).not.toContain(owner.id);
  });

  it('counts each general word by itself, also at the same time', async () => {
    await Promise.all(
      Array.from({ length: 8 }, () => find('Export the highlighted passages of Emma')),
    );
    expect((await readCounts(system(ctx))).missed).toEqual([
      { what: 'export', n: 8 },
      { what: 'highlight', n: 8 },
    ]);
  });

  it('goes after 90 days', async () => {
    await says('listSeries');
    await pruneCounts(system(ctx));
    expect((await readCounts(system(ctx))).ran).toHaveLength(1);
    await ctx.sql`
      update settings set updated_at = now() - interval '91 days' where key like 'agent-reads:%'`;
    await ctx.sql`insert into settings (key, value) values ('other', '1') on conflict do nothing`;
    await pruneCounts(system(ctx));
    expect((await readCounts(system(ctx))).ran).toEqual([]);
    expect(await ctx.sql`select 1 from settings where key = 'other'`).toHaveLength(1);
    await ctx.sql`delete from settings where key = 'other'`;
  });
});

it('is off by one setting', async () => {
  ctx.config.agentApiReads = false;
  try {
    const { tools } = await (await connectAs(owner.writeToken)).listTools();
    expect(tools.map((t) => t.name).filter((n) => n.endsWith('_read_operation'))).toEqual([]);
  } finally {
    ctx.config.agentApiReads = true;
  }
});
