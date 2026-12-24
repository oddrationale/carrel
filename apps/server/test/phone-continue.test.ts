/**
 * Which books the Android app has in Continue, held against what this server says. A book has one or two files, which
 * were read or finished, here or on another device, with the place sent or not. The app has the server's answer from
 * before that, from in between, from after it, or none. In every case it must show what the server says of all that the
 * app can know by then.
 */
import { randomUUID } from 'node:crypto';
import type { BookDetail, CatalogBook, LibraryHome, PutProgressRequest } from '@carrel/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vite-plus/test';
import { booksToContinue, placesHere } from '../../mobile/src/offline/library.js';
import { openPhone, type Asked, type Phone } from '../../mobile/src/offline/phone.js';
import { folderDisk } from '../../web/test/folder-disk.js';
import { asOwner, ctx, ids, reset, startWorld, stopWorld } from './access-world.js';

/** What happened to a file. */
const DONE = ['nothing', 'sent', 'waiting', 'elsewhere'] as const;
interface Event {
  how: (typeof DONE)[number];
  fraction: number;
}
const EVENTS: Event[] = DONE.flatMap((how): Event[] =>
  (how === 'nothing' ? [0] : [0.4, 1]).map((fraction) => ({ how, fraction })),
);
/** When the front page was asked for. */
const ANSWERS = ['none', 'before', 'between', 'after'] as const;
type Answer = (typeof ANSWERS)[number];

/** The books: what their two files are, the one that is read first and the other. */
const BOOKS: Record<string, string[]> = {
  'one file': ['full'],
  'two files': ['full', 'full'],
  'the companion second': ['full', 'companion'],
  'the companion first': ['companion', 'full'],
};
const names = Object.keys(BOOKS);
const details = new Map<string, BookDetail>();
const nameOf = new Map<string, string>();

beforeAll(async () => {
  await startWorld('continue');
  await reset();
  await ctx.sql`delete from books`;
  for (const [name, extents] of Object.entries(BOOKS)) {
    const [b] = await ctx.sql<{ id: string }[]>`
      insert into books (owner_id, title, sort_title, norm_title, folder, cover_color)
      values (${ids.owner}, ${name}, ${name}, ${name}, ${randomUUID()}, '#334455') returning id`;
    for (const [i, extent] of extents.entries())
      await ctx.sql`insert into editions (book_id, kind, format, title, content_hash, extent)
        values (${b!.id}, ${i ? 'audiobook' : 'ebook'}, ${i ? 'mp3' : 'epub'}, ${String(i)}, ${randomUUID()}, ${extent})`;
    details.set(name, await asOwner('GET', `/books/${b!.id}`));
    nameOf.set(b!.id, name);
  }
});
afterAll(stopWorld);

const fileOf = (name: string, i: number) =>
  details.get(name)!.editions.find((e) => e.title === String(i))?.id;
/** (So that no two things happen at the same time.) */
const tick = () => new Promise((r) => setTimeout(r, 2));
const put = (id: string, body: PutProgressRequest) => asOwner('PUT', `/progress/${id}`, body);
const putNow = (id: string, fraction: number) =>
  put(id, {
    locator: { editionId: id },
    fraction,
    label: 'Here',
    clientUpdatedAt: new Date().toISOString(),
  });
const home = (): Promise<LibraryHome> => asOwner('GET', '/library/home');
/** By book, how far it says that they are. */
const lines = (books: { id: string; progress?: { kind: string; fraction: number } }[]) =>
  Object.fromEntries(
    books.map((b) => [nameOf.get(b.id)!, `${b.progress!.kind} ${b.progress!.fraction}`]),
  );

/** What the server says after just this, wherever it happened. */
const said = new Map<string, Record<string, string>>();
async function serverAfter(events: (Event | null)[]) {
  const key = events.map((e) => (e && e.how !== 'nothing' ? e.fraction : '-')).join();
  const before = said.get(key);
  if (before) return before;
  await ctx.sql`delete from progress`;
  for (const [i, e] of events.entries()) {
    if (e && e.how !== 'nothing')
      for (const name of names) {
        const id = fileOf(name, i);
        if (id) await putNow(id, e.fraction);
      }
    await tick();
  }
  const answer = lines((await home()).continue);
  said.set(key, answer);
  return answer;
}

/** What the app shows after both, with this answer. And what it shows once all has been sent and it has asked again. */
async function appAfter(events: Event[], when: Answer) {
  await ctx.sql`delete from progress`;
  const disk = folderDisk();
  let phone!: Phone;
  const open = () => (phone = openPhone({ disk, userId: ids.owner }));
  const online = () =>
    phone.connect({
      client: {
        book: () => Promise.reject(new Error('Not asked')),
        libraryCatalog: () => Promise.reject(new Error('Not asked')),
        progress: (id) => asOwner('GET', `/progress/${id}`),
        putProgress: put,
      },
      url: 'http://carrel.test',
      remote: { book: () => Promise.reject(new Error('Not asked')) } as never,
    });
  let answer: { asked: Asked; home: LibraryHome } | null = null;
  const ask = async () => {
    const asked = phone.asking();
    answer = { asked, home: await home() };
    await tick();
  };
  const shown = () => {
    const books = [...details.values()];
    const { downloads, ...rest } = phone;
    const here = placesHere(
      { ...rest, downloads: { ...downloads, books: () => books } },
      answer?.asked,
    );
    return lines(booksToContinue(books as unknown as CatalogBook[], answer?.home.continue, here));
  };
  try {
    open();
    online();
    if (when === 'before') await ask();
    for (const [i, { how, fraction }] of events.entries()) {
      for (const name of names) {
        const id = fileOf(name, i);
        if (!id || how === 'nothing') continue;
        if (how === 'elsewhere') {
          await putNow(id, fraction);
          continue;
        }
        const { places } = phone;
        places.keep({ locator: { editionId: id }, fraction, label: 'Here' }, places.moved());
        if (how === 'sent') await places.send(id);
      }
      await tick();
      if (when === (i ? 'after' : 'between')) await ask();
    }
    if (when === 'none') {
      // It starts again, without a connection.
      phone.close();
      open();
    }
    const waiting = events.reduce(
      (n, e, i) => n + (e.how === 'waiting' ? names.filter((name) => fileOf(name, i)).length : 0),
      0,
    );
    expect(phone.unsent).toBe(waiting);
    const now = shown();
    online();
    for (const { editions } of details.values())
      for (const { id } of editions) await phone.places.send(id);
    expect(phone.unsent).toBe(0);
    await tick();
    await ask();
    return { now, later: shown(), server: lines(answer!.home.continue) };
  } finally {
    phone.close();
    disk.end();
  }
}

/** What the app can know of what happened to a file: all that happened here, and else what the answer is after. */
const knows = (e: Event, i: number, when: Answer) =>
  e.how !== 'elsewhere' || when === 'after' || (when === 'between' && i === 0);

/**
 * An answer only names the books to go on with. So of one that isn't named the app can't tell that it was finished
 * elsewhere, when there is a place here that the answer is without: the book shows until the server has that place.
 */
const cantTell = (events: Event[], name: string, when: Answer): boolean => {
  const news = events.some(
    (e, i) =>
      BOOKS[name]![i] === 'full' &&
      (e.how === 'waiting' ||
        (e.how === 'sent' && (when === 'before' || (when === 'between' && i === 1)))),
  );
  const finished = events.some(
    (e, i) => BOOKS[name]![i] === 'full' && e.how === 'elsewhere' && e.fraction === 1,
  );
  return news && finished;
};

describe.each(ANSWERS)('with an answer from %s', (when) => {
  it.each(EVENTS)(
    'when the first file is $how at $fraction',
    { timeout: 60_000 },
    async (first) => {
      for (const second of EVENTS) {
        const events = [first, second];
        const what = `then the other one ${second.how} at ${second.fraction}`;
        const { now, later, server } = await appAfter(events, when);
        const known = events.map((e, i) => (knows(e, i, when) ? e : null));
        const expected = { ...(await serverAfter(known)) };
        for (const name of names) {
          if (
            !cantTell(
              known.map((e) => e ?? { how: 'nothing', fraction: 0 }),
              name,
              when,
            )
          )
            continue;
          // (Only what was done here, then.)
          const mine = events.map((e) => (e.how === 'elsewhere' ? null : e));
          const only = (await serverAfter(mine))[name];
          if (only) expected[name] = only;
        }
        expect(now, what).toEqual(expected);
        // In the end both say the same of everything.
        expect(later, `${what}, in the end`).toEqual(server);
        expect(server, `${what}, in the end`).toEqual(await serverAfter(events));
      }
    },
  );
});
