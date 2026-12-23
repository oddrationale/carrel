import { expect, test } from 'vite-plus/test';
import { booksOf } from '../src/lib/upload';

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
