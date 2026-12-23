import { expect, test, vi } from 'vite-plus/test';
import { api, ApiError } from '../src/lib/api';
import * as sender from '../src/lib/send-file';
import { booksOf, forgetSending, sendAgain, sendBooks } from '../src/lib/upload';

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

test('trying an audiobook again checks its uploads and sends only the missing files', async () => {
  const idle = vi.fn();
  vi.stubGlobal('window', { addEventListener: vi.fn(), removeEventListener: idle });
  const send = vi
    .spyOn(sender, 'sendFile')
    .mockResolvedValueOnce('expired')
    .mockResolvedValueOnce('kept')
    .mockRejectedValueOnce(new ApiError(0, 'network_error', ''))
    .mockResolvedValueOnce('resent')
    .mockResolvedValueOnce('last');
  const progress = vi
    .spyOn(api, 'uploadProgress')
    .mockRejectedValueOnce(new ApiError(404, 'not_found', ''))
    .mockResolvedValueOnce({
      id: 'kept',
      name: 'Cloud Garden 2.mp3',
      sizeBytes: 1,
      receivedBytes: 1,
      finished: true,
    });
  const add = vi.spyOn(api, 'addBook').mockResolvedValue({
    book: { id: 'book', title: 'Cloud Garden', joined: false },
  });
  const files = [1, 2, 3].map((i) => new File(['x'], `Cloud Garden ${i}.mp3`));
  try {
    sendBooks(files);
    await vi.waitFor(() => expect(idle).toHaveBeenCalledTimes(1));
    expect(add).not.toHaveBeenCalled();

    sendAgain(1);
    await vi.waitFor(() => expect(idle).toHaveBeenCalledTimes(2));
    expect(progress.mock.calls).toEqual([['expired'], ['kept']]);
    expect(progress.mock.invocationCallOrder[1]).toBeLessThan(send.mock.invocationCallOrder[3]);
    expect(send.mock.calls.map(([file]) => file)).toEqual([...files, files[0], files[2]]);
    expect(add).toHaveBeenCalledExactlyOnceWith({ files: ['resent', 'kept', 'last'] });
  } finally {
    forgetSending();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }
});
