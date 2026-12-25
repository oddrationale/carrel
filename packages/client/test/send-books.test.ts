import { afterEach, beforeEach, expect, test, vi } from 'vite-plus/test';
import { ApiError, booksOf, createBookSender, sendingText } from '../src/index.js';

const f = (...names: string[]) => names.map((name) => ({ name }));
const of = (...names: string[]) => {
  const { books, others } = booksOf(f(...names));
  return { books: books.map((b) => b.files.map((x) => x.name)), others: others.map((x) => x.name) };
};

test('each ebook and each M4B is a book, whatever its letters', () => {
  expect(of('a.epub', 'B.PDF', 'c.m4b')).toEqual({
    books: [['a.epub'], ['B.PDF'], ['c.m4b']],
    others: [],
  });
});

test('other audio files are one audiobook, in the order of their numbers', () => {
  expect(of('part 10.mp3', 'part 2.mp3', 'x.epub', 'part 1.mp3').books).toEqual([
    ['x.epub'],
    ['part 1.mp3', 'part 2.mp3', 'part 10.mp3'],
  ]);
  expect(booksOf(f('1.mp3', '2.mp3')).books[0].name).toBe('1.mp3 and 1 more');
  expect(booksOf(f('1.mp3')).books[0].name).toBe('1.mp3');
});

test('anything else is said to be no book', () => {
  expect(of('cover.jpg', 'README', '.epub')).toEqual({
    books: [['.epub']],
    others: ['cover.jpg', 'README'],
  });
});

/** A server that answers as told, and a list of books for it. */
function setUp() {
  const send = vi.fn<(file: { name: string }) => Promise<string>>(async (file) => file.name);
  const api = {
    addBook: vi.fn(),
    uploadProgress: vi.fn(),
    jobs: vi.fn(),
  };
  api.addBook.mockResolvedValue({ book: { id: 'book', title: 'Cloud Garden', joined: false } });
  const changed = vi.fn();
  const sender = createBookSender<{ name: string; size: number }>({
    api: () => api,
    send,
    changed,
  });
  const choose = (...names: string[]) => sender.choose(names.map((name) => ({ name, size: 1 })));
  const said = () => sender.list().map((s) => `${s.name}: ${sendingText(s)}`);
  return { sender, send, api, changed, choose, said };
}
const lost = () => new ApiError(0, 'network_error', '');
beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());
const later = (ms = 0) => vi.advanceTimersByTimeAsync(ms);

test('nothing is sent before they say so, and what is no book says it', async () => {
  const { sender, send, choose, said } = setUp();
  choose('a.epub', 'cover.jpg');
  await later(60_000);
  expect(send).not.toHaveBeenCalled();
  expect(sender.busy()).toBe(false);
  expect(said()).toEqual(['a.epub: ', 'cover.jpg: File type not supported.']);

  sender.start();
  expect(sender.busy()).toBe(true);
  await later();
  expect(send).toHaveBeenCalledOnce();
  expect(said()[0]).toBe('a.epub: Added Cloud Garden.');
  sender.clear();
  expect(sender.list()).toEqual([]);
});

test('what was only chosen can be let go while another one is sent', async () => {
  const { sender, send, choose, said } = setUp();
  send.mockImplementation(() => new Promise(() => {}));
  choose('a.epub');
  sender.start();
  choose('b.epub');
  sender.unchoose();
  expect(said()).toEqual(['a.epub: Uploading · 0%']);
});

test('trying an audiobook again checks its uploads and sends only the missing files', async () => {
  const { sender, send, api, choose, said } = setUp();
  send
    .mockResolvedValueOnce('expired')
    .mockResolvedValueOnce('kept')
    .mockRejectedValueOnce(lost())
    .mockResolvedValueOnce('resent')
    .mockResolvedValueOnce('last');
  api.uploadProgress.mockImplementation(async (id: string) => {
    if (id === 'expired') throw new ApiError(404, 'not_found', '');
    return { finished: true };
  });
  choose('1.mp3', '2.mp3', '3.mp3');
  sender.start();
  await later();
  expect(said()).toEqual(['1.mp3 and 2 more: Connection lost. Try again.']);
  expect(api.addBook).not.toHaveBeenCalled();

  sender.again(sender.list()[0]!.id);
  await later();
  const names = send.mock.calls.map(([file]) => file.name);
  expect(names).toEqual(['1.mp3', '2.mp3', '3.mp3', '1.mp3', '3.mp3']);
  expect(api.addBook).toHaveBeenCalledExactlyOnceWith({ files: ['resent', 'kept', 'last'] });
});

test('a large one is the server’s work, and says how that went', async () => {
  const { sender, api, changed, choose, said } = setUp();
  api.addBook.mockResolvedValue({ job: { id: 'job' } });
  api.jobs
    .mockResolvedValueOnce({ items: [{ id: 'job', status: 'running' }] })
    .mockRejectedValueOnce(lost())
    .mockResolvedValue({ items: [{ id: 'job', status: 'done', bookId: 'book' }] });
  choose('a.m4b');
  sender.start();
  await later(4_000);
  // The next one doesn’t wait for it, and clearing the list leaves it there.
  expect(sender.busy()).toBe(false);
  sender.clear();
  expect(said()).toEqual(['a.m4b: Adding…']);
  changed.mockClear();
  await later(6_000);
  expect(sender.list()[0]).toMatchObject({ state: 'added', bookId: 'book' });
  expect(changed).toHaveBeenCalledOnce();

  api.jobs.mockResolvedValue({ items: [{ id: 'job', status: 'failed', error: 'No audio.' }] });
  choose('b.m4b');
  sender.start();
  await later(4_000);
  expect(said()).toEqual(['a.m4b: Added.', 'b.m4b: No audio.']);
});

test('nothing goes on for someone who has signed out', async () => {
  const { sender, send, api, choose } = setUp();
  let arrive = (_id: string) => {};
  send.mockImplementationOnce(() => new Promise((r) => (arrive = r)));
  choose('a.epub', 'b.epub');
  sender.start();
  sender.forget();
  arrive('a');
  await later();
  expect(sender.list()).toEqual([]);
  expect(send).toHaveBeenCalledOnce();
  expect(api.addBook).not.toHaveBeenCalled();
});

test('says what the person can do about a book that is there already', async () => {
  const { sender, api, choose, said } = setUp();
  api.addBook
    .mockRejectedValueOnce(new ApiError(409, 'duplicate', 'For an agent.'))
    .mockRejectedValueOnce(lost());
  choose('a.epub', 'b.epub');
  sender.start();
  await later();
  expect(said()).toEqual([
    'a.epub: This book is already in your library.',
    'b.epub: Connection lost. Check if the book is in your library before you try again.',
  ]);
  // (Sending it once more could add it twice.)
  expect(sender.list().some((s) => s.again)).toBe(false);
});
