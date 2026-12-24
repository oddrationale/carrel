import { describe, expect, test } from 'vite-plus/test';
import { ApiError } from '@carrel/client';
import { addFile } from '../src/lib/add-file';
import { booksFound } from '../src/lib/every-book';

/** A server that writes down what it's asked, and someone who cancels during one of the steps. */
function adding(
  cancelDuring?: string,
  { failing = [] as string[], refused = undefined as Error | undefined, share = true } = {},
) {
  const asked: string[] = [];
  let cancelled = false;
  const step = async (what: string) => {
    asked.push(what);
    if (what === cancelDuring) cancelled = true;
    if (failing.includes(what)) throw refused ?? new Error(what);
  };
  const result = addFile(['one', 'two'], {
    share,
    send: (f) => step(`send ${f}`).then(() => `up-${f}`),
    addEdition: (uploads) =>
      step(`add ${uploads.map((u) => u.upload).join(' ')}`).then(() => ({ id: 'e' })),
    shareEdition: (id) => step(`share ${id}`),
    removeEdition: (id) => step(`remove ${id}`),
    cancelled: () => cancelled,
  });
  return result.then((r) => ({ ...r, asked }));
}

const ADD = 'add up-one up-two';

describe('adding a file to a book', () => {
  test('sends the files, adds them, and shares only when asked', async () => {
    expect(await adding()).toEqual({
      state: 'added',
      shared: true,
      asked: ['send one', 'send two', ADD, 'share e'],
    });
    const kept = await adding(undefined, { share: false });
    expect(kept).toEqual({ state: 'added', shared: false, asked: ['send one', 'send two', ADD] });
    // It's there, only not shared.
    expect(await adding(undefined, { failing: ['share e'] })).toMatchObject({
      state: 'added',
      shared: false,
      notShared: 'unknown',
    });
    const refused = new ApiError(403, 'forbidden', 'No.');
    expect(await adding(undefined, { failing: ['share e'], refused })).toMatchObject({
      shared: false,
      notShared: 'refused',
    });
  });

  test('cancelled while sending, nothing is added or shared', async () => {
    expect(await adding('send one')).toEqual({ state: 'cancelled', asked: ['send one'] });
    expect(await adding('send two')).toEqual({
      state: 'cancelled',
      asked: ['send one', 'send two'],
    });
    // (Cancelling breaks off the request that is going on.)
    expect(await adding('send one', { failing: ['send one'] })).toMatchObject({
      state: 'cancelled',
    });
  });

  test('cancelled while it’s being added, it isn’t shared and is taken out again', async () => {
    expect(await adding(ADD)).toEqual({
      state: 'cancelled',
      asked: ['send one', 'send two', ADD, 'remove e'],
    });
    expect(await adding('share e')).toEqual({
      state: 'cancelled',
      asked: ['send one', 'send two', ADD, 'share e', 'remove e'],
    });
    expect(await adding(ADD, { failing: ['remove e'] })).toMatchObject({ state: 'left' });
  });

  test('what goes wrong is told, unless it was cancelled', async () => {
    await expect(adding(undefined, { failing: [ADD] })).rejects.toThrow(ADD);
    expect(await adding(ADD, { failing: [ADD] })).toMatchObject({ state: 'cancelled' });
  });
});

test('selecting after a search keeps what the search found nearly right', () => {
  const book = (id: string, title: string, name: string) => ({
    id,
    title,
    authors: [{ id: name, name }],
  });
  const books = [
    book('f', 'Frankenstein', 'Mary Shelley'),
    book('m', 'Moby-Dick', 'Herman Melville'),
    book('p', 'Pride and Prejudice', 'Jane Austen'),
  ];
  const ids = (q: string, near?: { id: string }[]) => booksFound(books, q, near).map((b) => b.id);
  expect(ids('Frankenstien')).toEqual([]);
  // (Someone else's book that the search found isn't among one's own.)
  expect(ids('Frankenstien', [{ id: 'f' }, { id: 'theirs' }])).toEqual(['f']);
  expect(ids('melville', [])).toEqual(['m']);
  expect(ids('')).toEqual(['f', 'm', 'p']);
});
