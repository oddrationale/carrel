import { describe, expect, test } from 'vite-plus/test';
import { ApiError, createFileAdder, matchesBook, type BookDetail } from '@carrel/client';

const file = (name: string) => ({ name, size: 10 });
const PARTS = [file('one.mp3'), file('two.mp3')];
const THEIRS = { id: 'b', shared: true, sharedBy: { name: 'Pip' } };

/** A server that writes down what it's asked, and someone who cancels during one of the steps. */
function adding(
  cancelDuring?: string,
  {
    failing = [] as string[],
    error = new Error() as Error,
    share = true,
    book = {} as object,
  } = {},
) {
  const asked: string[] = [];
  looks = 0;
  const said: string[] = [];
  const step = async (what: string) => {
    asked.push(what);
    if (what === cancelDuring) adder.cancel();
    if (failing.includes(what)) throw error;
  };
  return new Promise<{ asked: string[]; said: string[]; problem?: string }>((resolve) => {
    let closed = false;
    const end = () => resolve({ asked, said, ...(problem() && { problem: problem()! }) });
    const problem = () => adder.state().problem;
    adder = createFileAdder(() => ({
      book: { ...THEIRS, ...book } as unknown as BookDetail,
      client: {
        addEdition: (_id, body) =>
          step(
            `add ${body.files.map((u) => u.upload).join(' ')}${body.share ? ' shared' : ''}`,
          ).then(() => ({ id: 'e' }) as never),
        shareEdition: (id) => step(`share ${id}`) as never,
        removeEdition: (id) => step(`remove ${id}`) as never,
        hideEdition: () => step('hide') as never,
        shareDerived: () => step('share derived') as never,
        hideDerived: () => step('hide derived') as never,
      },
      send: (f) => step(`send ${f.name}`).then(() => `up-${f.name}`),
      change: (_ids, run) => run(),
      say: (text) => said.push(text),
      changed: () => (looks += 1),
      close: () => (closed = true),
    }));
    adder.choose(PARTS);
    adder.share(share);
    void adder.add().then(() => {
      expect(closed).toBe(!cancelDuring && !problem());
      end();
    });
  });
}
/** How often the library was asked for again. */
let looks = 0;
let adder: ReturnType<typeof createFileAdder<{ name: string; size: number }>>;

const SEND = ['send one.mp3', 'send two.mp3'];
const ADD = 'add up-one.mp3 up-two.mp3';

describe('adding a file to a book', () => {
  test('sends the files, adds them, and shares only when asked', async () => {
    expect(await adding()).toEqual({
      asked: [...SEND, ADD, 'share e'],
      said: ['Added. Everyone can see it.'],
    });
    expect(await adding(undefined, { share: false })).toEqual({
      asked: [...SEND, ADD],
      said: ['Added. Only you can see it.'],
    });
    // It's there, only not shared.
    expect((await adding(undefined, { failing: ['share e'] })).said).toEqual([
      'Added. Check the book’s page to see if it is shared.',
    ]);
    const error = new ApiError(403, 'forbidden', 'No.');
    expect((await adding(undefined, { failing: ['share e'], error })).said).toEqual([
      'Added, but not shared. Only you can see it.',
    ]);
  });

  test('on one’s own book, the server is told with the file', async () => {
    const mine = { sharedBy: undefined };
    expect(await adding(undefined, { book: mine })).toEqual({
      asked: [...SEND, `${ADD} shared`],
      said: ['Added. Everyone can see it.'],
    });
    expect(await adding(undefined, { book: { ...mine, shared: false } })).toEqual({
      asked: [...SEND, ADD],
      said: ['Added.'],
    });
  });

  test('cancelled while sending, nothing is added or shared', async () => {
    expect(await adding(SEND[0])).toEqual({ asked: [SEND[0]], said: [] });
    expect(await adding(SEND[1])).toEqual({ asked: SEND, said: [] });
    // (Cancelling breaks off the request that is going on.)
    expect(await adding(SEND[0], { failing: [SEND[0]!] })).toEqual({ asked: [SEND[0]], said: [] });
  });

  test('cancelled while it’s being added, it isn’t shared and is taken out again', async () => {
    expect(await adding(ADD)).toEqual({ asked: [...SEND, ADD, 'remove e'], said: [] });
    expect(await adding('share e')).toEqual({
      asked: [...SEND, ADD, 'share e', 'remove e'],
      said: [],
    });
    expect((await adding(ADD, { failing: ['remove e'] })).said).toEqual([
      'The file was already added. You can delete it under Files.',
    ]);
  });

  test('what goes wrong is told, unless it was cancelled', async () => {
    const lost = new ApiError(0, 'network_error', '');
    expect(await adding(undefined, { failing: [ADD], error: lost })).toMatchObject({
      said: [],
      problem: 'Can’t reach the server. Check your connection and try again.',
    });
    const error = new ApiError(409, 'duplicate', '');
    expect(await adding(undefined, { failing: [ADD], error })).toMatchObject({
      problem: 'This file is already in this book.',
    });
    // Cancelled while the server doesn't answer: it may be there, and that is said. A refusal is sure.
    expect(await adding(ADD, { failing: [ADD], error: lost })).toEqual({
      asked: [...SEND, ADD],
      said: ['The server didn’t answer. The file may have been added.'],
    });
    expect(looks).toBe(1);
    expect(await adding(ADD, { failing: [ADD], error })).toEqual({
      asked: [...SEND, ADD],
      said: [],
    });
  });

  test('one book at a time, and a tick isn’t for other files', async () => {
    await adding(undefined, { failing: [ADD] });
    expect(adder.state()).toMatchObject({ files: PARTS, share: true });
    adder.choose([]);
    expect(adder.state().files).toEqual(PARTS);
    adder.choose([file('a.epub'), file('b.epub')]);
    expect(adder.state()).toEqual({
      files: [],
      share: false,
      problem: 'Choose one ebook, or all files of one audiobook.',
    });
    adder.choose([file('a.txt')]);
    expect(adder.state().problem).toBe('File type not supported: a.txt.');
  });
});

test('books are found by title or author, not by a near spelling', () => {
  const book = (title: string, name: string) => ({ title, authors: [{ id: name, name }] });
  const books = [book('Frankenstein', 'Mary Shelley'), book('Moby-Dick', 'Herman Melville')];
  const titles = (q: string) => books.filter((b) => matchesBook(b, q)).map((b) => b.title);
  expect(titles('Frankenstien')).toEqual([]);
  expect(titles('melville')).toEqual(['Moby-Dick']);
  expect(titles('')).toEqual(['Frankenstein', 'Moby-Dick']);
});
