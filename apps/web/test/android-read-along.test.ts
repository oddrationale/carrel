import { describe, expect, it } from 'vite-plus/test';
import { isSynced } from '../../mobile/src/lib/read-along';

type Book = Parameters<typeof isSynced>[0];

const pair = (audioEditionId: string, ebookEditionId: string) => ({
  audioEditionId,
  ebookEditionId,
});

const book = {
  editions: [
    { id: 'narrated', narration: { voice: 'a' } },
    { id: 'recorded' },
    { id: 'second' },
    { id: 'unsynced' },
  ],
  readAlong: pair('recorded', 'epub'),
  readAlongs: [pair('recorded', 'epub'), pair('second', 'other-epub')],
} as unknown as Book;

// Read along from the player keeps the audio where it is for these, and goes by the reading place else.
describe('a recording with its words matched to the text, on Android', () => {
  it('is a narration, and also an ordinary audiobook with its own read-along', () => {
    expect(isSynced(book, 'narrated')).toBe(true);
    expect(isSynced(book, 'recorded')).toBe(true);
    expect(isSynced(book, 'second')).toBe(true);
    expect(isSynced(book, 'unsynced')).toBe(false);
  });

  it('counts only the pair with the ebook that is open', () => {
    expect(isSynced(book, 'second', 'other-epub')).toBe(true);
    expect(isSynced(book, 'second', 'epub')).toBe(false);
  });
});
