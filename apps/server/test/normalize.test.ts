import { describe, expect, it } from 'vite-plus/test';
import {
  authorSurname,
  cleanTitle,
  bookKey,
  clip,
  coverColors,
  decideLink,
  displayAuthorName,
  normalizeAuthorName,
  normalizeTitle,
  safeSegment,
  sortTitle,
  splitPeople,
  subtitlesDiffer,
  COVER_PALETTE,
} from '../src/lib/normalize.js';
import { detailsFromTags } from '../src/worker/import.js';
import {
  chapterTitleFrom,
  titleFromName,
  isGenericFolderName,
  narratorFromTags,
} from '../src/worker/scan.js';

describe('normalizeTitle', () => {
  it.each([
    ['Moby Dick; Or, The Whale', 'moby dick'],
    ['Moby-Dick, or the Whale', 'moby dick'],
    ['Moby-Dick (Unabridged)', 'moby dick'],
    ['MOBY-DICK', 'moby dick'],
    ['The Adventures of Sherlock Holmes', 'adventures of sherlock holmes'],
    ["Alice's Adventures in Wonderland", 'alices adventures in wonderland'],
    ['Alice’s Adventures in Wonderland', 'alices adventures in wonderland'],
    ['Frankenstein; or, The Modern Prometheus', 'frankenstein'],
    ['Thinking, Fast and Slow: A Summary', 'thinking fast and slow'],
    ['A Tale of Two Cities [Dramatized]', 'tale of two cities'],
    ['Les Misérables', 'les miserables'],
    ['Pride & Prejudice', 'pride and prejudice'],
    [
      'Great Demo! How To Create And Execute Stunning Software Demonstrations: Third Edition',
      'great demo',
    ],
    ['Great Demo! (Unabridged)', 'great demo'],
    ["What's Our Problem? A Self-Help Book for Societies", 'whats our problem'],
    ["What's Our Problem?", 'whats our problem'],
  ])('%s -> %s', (input, out) => {
    expect(normalizeTitle(input)).toBe(out);
  });
});

describe('cleanTitle', () => {
  it.each([
    ['A Wizard of Earthsea (Unabridged)', 'A Wizard of Earthsea'],
    [
      'Getting Things Done: The Art of Stress-Free Productivity [Unabridged]',
      'Getting Things Done: The Art of Stress-Free Productivity',
    ],
    ['Moby-Dick (Abridged)', 'Moby-Dick (Abridged)'],
    ['Unabridged', 'Unabridged'],
  ])('%s -> %s', (input, out) => {
    expect(cleanTitle(input)).toBe(out);
  });
});

describe('authors', () => {
  it('takes the surname of the first author', () => {
    expect(authorSurname('Herman Melville')).toBe('melville');
    expect(authorSurname('Melville, Herman')).toBe('melville');
    expect(authorSurname('Arthur Conan Doyle')).toBe('doyle');
    expect(authorSurname('Martin Luther King Jr.')).toBe('king');
    expect(authorSurname('')).toBe('');
    expect(authorSurname(undefined)).toBe('');
  });
  it('shows "Last, First" as "First Last"', () => {
    expect(displayAuthorName('Melville, Herman')).toBe('Herman Melville');
    expect(displayAuthorName('Lewis Carroll')).toBe('Lewis Carroll');
  });
  it('doesn’t take two people for one', () => {
    const two = 'Anna B. Carver, Miles Pennington';
    expect(displayAuthorName(two)).toBe(two);
    expect(authorSurname(two)).toBe('carver');
    expect(displayAuthorName('Dana McGill, MD')).toBe('Dana McGill, MD');
    expect(authorSurname('Martin Luther King, Jr.')).toBe('king');
    expect(displayAuthorName('Conan Doyle, Arthur')).toBe('Arthur Conan Doyle');
    expect(displayAuthorName('Le Guin, Ursula K.')).toBe('Ursula K. Le Guin');
    expect(normalizeAuthorName('García Márquez, Gabriel')).toBe('gabriel garcia marquez');
  });
  it.each([
    ['Anna B. Carver, Miles Pennington', ['Anna B. Carver', 'Miles Pennington']],
    ['Lee Kim, Owen Behrens, Carl Stafford', ['Lee Kim', 'Owen Behrens', 'Carl Stafford']],
    ['Sophocles, Ivo Johnson - translator', ['Sophocles']],
    ['Homer, Robert Fagles', ['Homer', 'Robert Fagles']],
    ['Joe Hall, Brendan Moyle, Jan Schaffer (foreword)', ['Joe Hall', 'Brendan Moyle']],
    ['Ivo Johnson - translator', ['Ivo Johnson']],
    ['The Great Courses, Dan Rook', ['Dan Rook']],
    ['The Great Courses', ['The Great Courses']],
    ['Dana McGill, MD, John Small', ['Dana McGill', 'John Small']],
    ['Marta Rosen PhD', ['Marta Rosen']],
    ['Prof. Ann Lee, Ph.D., Lake State University', ['Prof. Ann Lee']],
    ['Martin Luther King, Jr.', ['Martin Luther King Jr.']],
    ['Melville, Herman', ['Herman Melville']],
    ['Carver, Anna; Pennington, Miles', ['Anna Carver', 'Miles Pennington']],
    ['Ann Lee, Bob Ray, and Cy Hull', ['Ann Lee', 'Bob Ray', 'Cy Hull']],
    ['LibriVox', []],
    [undefined, []],
  ])('people in “%s”', (tag, out) => {
    expect(splitPeople(tag)).toEqual(out);
  });
  it('never turns names around where commas only list people', () => {
    expect(splitPeople('Plutarch, Bob', { listed: true })).toEqual(['Plutarch', 'Bob']);
  });
  it('sorts titles without leading articles', () => {
    expect(sortTitle('The Odyssey')).toBe('Odyssey, The');
    expect(sortTitle('Moby-Dick')).toBe('Moby-Dick');
  });
});

describe('decideLink', () => {
  const key = bookKey('Moby Dick; Or, The Whale', 'Herman Melville');
  it('links an exact normalized title + surname match', () => {
    const d = decideLink(key, [
      { bookId: 'b1', normTitle: 'moby dick', normAuthor: 'melville', similarity: 1 },
    ]);
    expect(d).toEqual({ type: 'same', bookId: 'b1' });
  });
  it('links the LibriVox and Gutenberg spellings of the same book', () => {
    const a = bookKey('Moby-Dick', 'Herman Melville');
    const b = bookKey('Moby Dick; Or, The Whale', 'Melville, Herman');
    expect(a).toEqual(b);
  });
  it('flags a title-only fuzzy match as uncertain (different author)', () => {
    const d = decideLink(key, [
      { bookId: 'b2', normTitle: 'moby dick', normAuthor: 'someone', similarity: 1 },
    ]);
    expect(d.type).toBe('uncertain');
  });
  it('flags a close title with similarity > 0.6 as uncertain', () => {
    const d = decideLink(bookKey('Moby Dick Illustrated', 'Herman Melville'), [
      { bookId: 'b3', normTitle: 'moby dick', normAuthor: 'melville', similarity: 0.65 },
    ]);
    expect(d).toEqual({ type: 'uncertain', candidateBookId: 'b3', similarity: 0.65 });
  });
  it('imports separately when nothing is close', () => {
    expect(
      decideLink(key, [
        { bookId: 'b4', normTitle: 'odyssey', normAuthor: 'homer', similarity: 0.1 },
      ]),
    ).toEqual({ type: 'new' });
    expect(decideLink(key, [])).toEqual({ type: 'new' });
  });
  it.each([
    ['Letters: A Selection, Volume 1', 'Letters: A Selection, Volume 2', true],
    ['Trail Food: Oak Edition', 'Trail Food: Origin Edition', true],
    ['Setup Guide: Outlook for Web', 'Setup Guide: Outlook for Windows', true],
    ['Moby Dick; Or, The Whale', 'Moby-Dick', false],
    ['Great Demo! How To Demo', 'Great Demo! How To Demo: Third Edition', false],
    ['Eating: Food, solved.', 'Eating: Food, Solved', false],
    [
      'Excel: The Definitive Guide to Applications Using Excel and VBA',
      'Excel: The Definitive Guide to Applications Using Excel, VBA and .NET (2nd Edition)',
      false,
    ],
  ])('subtitles of “%s” and “%s” differ: %s', (a, b, out) => {
    expect(subtitlesDiffer(a, b)).toBe(out);
    expect(subtitlesDiffer(b, a)).toBe(out);
  });
  it('keeps volumes and editions of a series apart', () => {
    const book = (bookId: string, title: string, formats: string[]) => ({
      bookId,
      title,
      formats,
      ...bookKey(title, 'A. Cook'),
      similarity: 1,
    });
    const have = [
      book('oak', 'Trail Food: Oak Edition', ['pdf']),
      book('delta', 'Trail Food: Delta Edition', ['pdf']),
    ];
    const decide = (title: string, format: string) =>
      decideLink(bookKey(title, 'A. Cook'), have, { title, format });
    expect(decide('Trail Food: Origin Edition', 'pdf')).toEqual({ type: 'new' });
    expect(decide('Trail Food: Delta Edition', 'm4b')).toEqual({ type: 'same', bookId: 'delta' });
    expect(decide('Trail Food', 'm4b')).toEqual({ type: 'same', bookId: 'oak' });
    // Another format under another subtitle could be either: ask.
    expect(decide('Trail Food: A Year Outside', 'm4b').type).toBe('uncertain');
  });
  it('doesn’t ask about titles that differ only in a number', () => {
    const c = { bookId: 'l1', normAuthor: 'moran', similarity: 0.95 };
    expect(
      decideLink(bookKey('Course Lesson 2', 'B. Moran'), [{ ...c, normTitle: 'course lesson 1' }]),
    ).toEqual({ type: 'new' });
  });
});

describe('cover colours', () => {
  it('derive a stable palette colour from the title', () => {
    const a = coverColors('Moby-Dick');
    expect(coverColors('Moby Dick; Or, The Whale')).toEqual(a);
    expect(COVER_PALETTE.map((p) => p[0])).toContain(a.color);
  });
});

describe('file names', () => {
  it('guesses titles and chapter names', () => {
    expect(titleFromName('/x/pg11-alices-adventures-in-wonderland.epub')).toBe(
      'Alices adventures in wonderland',
    );
    expect(titleFromName('/x/The_Odyssey.m4b')).toBe('The Odyssey');
    expect(chapterTitleFrom('wonderland_ch_01', 'wonderland_ch_01_64kb.mp3', 0)).toBe('Chapter 1');
    expect(
      chapterTitleFrom('Chapter 000: Etymology and Extracts', 'mobydick_000_melville_64kb.mp3', 0),
    ).toBe('Chapter 000: Etymology and Extracts');
    expect(chapterTitleFrom(undefined, '07.mp3', 6)).toBe('Track 7');
    expect(isGenericFolderName('CD 1')).toBe(true);
    expect(isGenericFolderName('Moby-Dick')).toBe(false);
  });
});

describe('narratorFromTags', () => {
  it('reads Audible-style composer tags', () => {
    expect(narratorFromTags({ artist: 'Ursula K. Le Guin', composer: 'Rob Inglis' })).toBe(
      'Rob Inglis',
    );
  });
  it('keeps an author who narrates their own book', () => {
    expect(narratorFromTags({ album_artist: 'David Allen', composer: 'David Allen' })).toBe(
      'David Allen',
    );
  });
  it('ignores composer when it is the only name (it is used as the author)', () => {
    expect(narratorFromTags({ composer: 'Herman Melville' })).toBeUndefined();
  });
  it('prefers an explicit narrator tag or "read by"', () => {
    expect(narratorFromTags({ artist: 'X', narrator: 'A', composer: 'B' })).toBe('A');
    expect(narratorFromTags({ comment: 'Read by Jim Dale.' })).toBe('Jim Dale');
    expect(narratorFromTags({ comment: 'Read by Ann Lee and Bob Ray in one go.' })).toBe(
      'Ann Lee and Bob Ray',
    );
  });
  it('doesn’t take a phrase in the description for a name', () => {
    const description = 'His books, read by new generations and loved.';
    expect(narratorFromTags({ artist: 'X', composer: 'Ann Lee', description })).toBe('Ann Lee');
    expect(narratorFromTags({ artist: 'X', description })).toBeUndefined();
    expect(narratorFromTags({ comment: 'Read by the author.' })).toBeUndefined();
  });
});

describe('detailsFromTags', () => {
  const audible = { audible_asin: 'B000000000' };
  it('takes two names in Audible’s tags for two people', () => {
    const tags = { album: 'Two Oars', artist: 'Prow, Stern', composer: 'Cy Hull, Di Mast' };
    expect(detailsFromTags({ ...tags, ...audible })).toEqual({
      title: 'Two Oars',
      authors: ['Prow', 'Stern'],
      narrators: ['Cy Hull', 'Di Mast'],
    });
    expect(detailsFromTags(tags).authors).toEqual(['Stern Prow']);
  });
  it('leaves out people with another role, and phrases', () => {
    const tags = {
      album: 'Old Songs',
      artist: 'Homer, Eve Keel - translator',
      composer: 'Fay Deck',
      description: 'Songs, read by the poet. With notes.',
    };
    expect(detailsFromTags({ ...tags, ...audible })).toMatchObject({
      authors: ['Homer'],
      narrators: ['Fay Deck'],
    });
  });
  it('doesn’t take a link for the title', () => {
    const album = 'https://m.example.com/x.mp4 |ad| A sailor must save the harbour.';
    expect(detailsFromTags({ album, title: 'The Harbour' }).title).toBe('The Harbour');
  });
});

describe('details of any length', () => {
  const LONG = 1_000_000;
  // Each of these took minutes, with the whole server waiting.
  it.each([
    ['brackets', '('.repeat(LONG)],
    ['square brackets', '['.repeat(LONG)],
    ['spaces', `x${' '.repeat(LONG)}y`],
    ['spaces and dashes', ' - '.repeat(LONG / 4)],
    ['commas', 'a, '.repeat(LONG / 4)],
  ])('are dealt with at once: %s', (_, s) => {
    const start = performance.now();
    normalizeTitle(s);
    cleanTitle(s);
    subtitlesDiffer(s, `${s}: 2`);
    authorSurname(s);
    splitPeople(s);
    splitPeople(s, { listed: true });
    safeSegment(s);
    chapterTitleFrom(s, 'track.mp3', 0);
    expect(performance.now() - start).toBeLessThan(2000);
  });
  it('are cut between characters', () => {
    expect(clip('ab😀', 3)).toBe('ab');
    expect(clip('ab😀', 4)).toBe('ab😀');
  });
  it('leave ordinary titles as they are', () => {
    const long = `The ${'very '.repeat(60)}long title`;
    expect(cleanTitle(`${long} (Unabridged)`)).toBe(long);
  });
});

describe('safeSegment', () => {
  it('is never a way out of the folder', () => {
    for (const s of ['..', ' ..', '/..', '../..', '. .', '\\..\\', '. /.. '])
      expect(safeSegment(s)).not.toMatch(/^\./);
    expect(safeSegment('../../etc')).toBe('etc');
    expect(safeSegment('...And Then')).toBe('And Then');
  });
  it('fits in a file name in any alphabet', () => {
    for (const s of ['書'.repeat(300), '😀'.repeat(300), 'Я'.repeat(300)])
      expect(
        Buffer.byteLength(`${safeSegment(s)} [00000000-0000-0000-0000-000000000000]`),
      ).toBeLessThan(256);
    expect(safeSegment('銀河鉄道の夜')).toBe('銀河鉄道の夜'.normalize('NFKD').replace(/[̀-ͯ]/g, ''));
  });
});
