/**
 * What someone who isn't the owner should be able to do, and can't until books, shelves, cards and
 * settings have owners (issue #41). access.test.ts expects each of these to fail, for that reason only.
 * The list must be empty when the issue is finished.
 */
import { zipSync, strToU8 } from 'fflate';
import type { FullLibrary } from './full-library.js';
import type { TestPerson } from './people.js';

interface World {
  /** The other person's requests; throws the answer when it isn't a success */
  call: (method: string, url: string, body?: unknown, bearer?: string) => Promise<any>;
  /** Their agent's */
  mcp: (tool: string, args: Record<string, unknown>) => Promise<string>;
  owner: TestPerson;
  library: FullLibrary;
}

const provenance = { madeBy: 'owner' };

/** A text file sent by the other person, to add to something. */
const send = async (w: World, name: string, body: string): Promise<string> =>
  (await w.call('POST', `/uploads?name=${name}`, body)).id;

const addBook = async (w: World): Promise<string> => {
  const epub = Buffer.from(
    zipSync({ mimetype: strToU8('application/epub+zip'), 'c1.xhtml': strToU8('<p>Mine</p>') }),
  ).toString('latin1');
  const text = await w.mcp('add_book', { upload_ids: [await send(w, 'mine.epub', epub)] });
  return /book_id: (\S+)/.exec(text)![1]!;
};

const expectOwnerSees = async (w: World, url: string, n: number) => {
  const { items } = await w.call('GET', url, undefined, w.owner.session);
  if (items.length !== n) throw new Error(`The owner sees ${items.length} at ${url}, not ${n}.`);
};

export const NOT_YET: { what: string; attempt: (w: World) => Promise<void> }[] = [
  {
    what: 'has shelves of their own, which the owner doesn’t see',
    attempt: async (w) => {
      const s = await w.call('POST', '/shelves', { name: 'Mine' });
      await w.call('PATCH', `/shelves/${s.id}`, { name: 'Still mine' });
      await expectOwnerSees(w, '/shelves', 1);
    },
  },
  {
    what: 'has settings of their own',
    attempt: async (w) => {
      await w.call('PATCH', '/settings', { newCardsPerDay: 30 });
      const s = await w.call('GET', '/settings', undefined, w.owner.session);
      if (s.newCardsPerDay !== 10) throw new Error('That changed the owner’s settings.');
    },
  },
  {
    what: 'sends files',
    attempt: async (w) => {
      await send(w, 'mine.txt', 'Mine');
    },
  },
  {
    what: 'adds a book, which the owner doesn’t see, not even as whoever runs the server',
    attempt: async (w) => {
      await w.call('GET', `/books/${await addBook(w)}`);
      await expectOwnerSees(w, '/books', 2);
    },
  },
  {
    what: 'reads, listens, makes cards and notes in a book of their own',
    attempt: async (w) => {
      const book = await addBook(w);
      const [e] = (await w.call('GET', `/books/${book}`)).editions;
      await w.call('PUT', `/progress/${e.id}`, {
        locator: { editionId: e.id, fraction: 0.5 },
        fraction: 0.5,
        label: 'Half',
        clientUpdatedAt: new Date().toISOString(),
      });
      const card = await w.call('POST', '/cards', { bookId: book, question: 'Q', answer: 'A' });
      await w.call('POST', `/review/${card.id}`, { rating: 'good', durationMs: 900 });
      const note = { kind: 'summary', title: 'Mine', format: 'markdown', body: 'Mine', provenance };
      await w.call('POST', `/books/${book}/derived`, note);
    },
  },
  {
    what: 'puts a book in the trash and takes it out again',
    attempt: async (w) => {
      const book = await addBook(w);
      await w.call('DELETE', `/books/${book}`);
      await expectOwnerSees(w, '/trash', 1);
      await w.call('POST', `/trash/${book}/restore`);
    },
  },
  {
    what: 'has an agent that makes a shelf for them',
    attempt: async (w) => {
      await w.mcp('create_shelf', { name: 'Mine' });
      await expectOwnerSees(w, '/shelves', 1);
    },
  },
];
