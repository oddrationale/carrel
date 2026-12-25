import { describe, expect, it } from 'vite-plus/test';
import {
  computeJump,
  isMatter,
  shouldAcceptProgress,
  chapterAt,
  formatClock,
  paragraphAt,
  textBefore,
} from '../src/lib/progress.js';

const t = (s: string) => new Date(s);

describe('last writer wins', () => {
  it('accepts newer or equal client times, rejects older', () => {
    expect(shouldAcceptProgress(null, t('2026-01-01T10:00:00Z'))).toBe(true);
    const existing = { updatedAt: t('2026-01-01T10:00:00Z') };
    expect(shouldAcceptProgress(existing, t('2026-01-01T10:00:01Z'))).toBe(true);
    expect(shouldAcceptProgress(existing, t('2026-01-01T10:00:00Z'))).toBe(true);
    expect(shouldAcceptProgress(existing, t('2026-01-01T09:59:59Z'))).toBe(false);
  });
});

const spine = [
  { href: 'front.xhtml', chars: 1000, label: 'Contents' },
  { href: 'ch1.xhtml', chars: 4000, label: 'Chapter 1' },
  { href: 'ch2.xhtml', chars: 5000, label: 'Chapter 2' },
];
const chapters = [
  { index: 0, title: 'Chapter 1', startMs: 0, endMs: 600_000 },
  { index: 1, title: 'Chapter 2', startMs: 600_000, endMs: 1_200_000 },
];
const prog = (editionId: string, fraction: number) => ({
  editionId,
  locator: { editionId },
  fraction,
  label: '',
  updatedAt: t('2026-01-01T10:00:00Z'),
});

describe('jump hint (fraction conversion, no alignment)', () => {
  it('finds the chapter at a time, and writes it as a clock', () => {
    expect(chapterAt(chapters, 700_000)?.title).toBe('Chapter 2');
    expect(formatClock(3_725_000)).toBe('1:02:05');
  });

  it('offers a jump into the ebook when you listened further', () => {
    const j = computeJump({
      reading: prog('e', 0.1),
      listening: prog('a', 0.6),
      ebook: { id: 'e', spine },
      audiobook: { id: 'a', durationMs: 1_200_000, chapters },
    });
    expect(j).toEqual({
      from: 'audiobook',
      to: 'ebook',
      label: 'Chapter 2',
      locator: { editionId: 'e', fraction: 0.6, href: 'ch2.xhtml' },
      at: { href: 'ch2.xhtml', within: 0.2 },
    });
  });

  it('offers a jump into the audiobook when you read further', () => {
    const j = computeJump({
      reading: prog('e', 0.75),
      listening: prog('a', 0.1),
      ebook: { id: 'e', spine },
      audiobook: { id: 'a', durationMs: 1_200_000, chapters },
    });
    expect(j).toEqual({
      from: 'ebook',
      to: 'audiobook',
      label: 'Chapter 2',
      locator: { editionId: 'a', fraction: 0.75, audioMs: 900_000 },
    });
  });

  it('goes by the paragraph they read, not by a fraction that the reader counts its own way', () => {
    const far = { ...prog('e', 0.9), locator: { editionId: 'e', href: 'ch1.xhtml' } };
    const input = {
      listening: prog('a', 0.6),
      ebook: { id: 'e', spine },
      audiobook: { id: 'a', durationMs: 1_200_000, chapters },
    };
    // Lengths of the paragraphs in chapter 1: the third starts at a quarter.
    const within = textBefore([400, 600, 1000, 2000], 2);
    expect(within).toBe(0.25);
    expect(computeJump({ ...input, reading: { ...far, within } })).toMatchObject({
      to: 'ebook',
      at: { href: 'ch2.xhtml', within: 0.2 },
    });
    expect(
      computeJump({ ...input, listening: prog('a', 0.05), reading: { ...far, within } }),
    ).toMatchObject({ to: 'audiobook', locator: { audioMs: 150_000 } });
  });

  it('finds the paragraph at a share of a chapter’s text', () => {
    const lengths = [400, 600, 1000, 2000];
    expect([0, 0.2, 0.3, 0.9, 1].map((within) => paragraphAt(lengths, within))).toEqual([
      0, 1, 2, 3, 3,
    ]);
    expect(paragraphAt([], 0.5)).toBe(0);
  });

  it('stays quiet when the places are close or one is missing', () => {
    const base = {
      ebook: { id: 'e', spine },
      audiobook: { id: 'a', durationMs: 1_200_000, chapters },
    };
    expect(
      computeJump({ ...base, reading: prog('e', 0.5), listening: prog('a', 0.505) }),
    ).toBeUndefined();
    expect(computeJump({ ...base, reading: prog('e', 0.5) })).toBeUndefined();
  });
});

describe('jump hint and front/back matter', () => {
  // Standard Ebooks layout: imprint up front, list of illustrations, colophon and uncopyright at the back.
  const se = [
    { href: 'epub/text/titlepage.xhtml', chars: 0, label: 'Titlepage' },
    { href: 'epub/text/imprint.xhtml', chars: 1000, label: 'Imprint' },
    { href: 'epub/text/chapter-1.xhtml', chars: 10_000, label: 'I: Down the Rabbit-Hole' },
    { href: 'epub/text/chapter-2.xhtml', chars: 10_000, label: 'II: The Pool of Tears' },
    {
      href: 'epub/text/chapter-3.xhtml',
      chars: 10_000,
      label: 'III: A Caucus-Race and a Long Tale',
    },
    { href: 'epub/text/loi.xhtml', chars: 3000, label: 'List of Illustrations' },
    { href: 'epub/text/colophon.xhtml', chars: 1000, label: 'Colophon' },
    { href: 'epub/text/uncopyright.xhtml', chars: 2000, label: 'Uncopyright' },
  ];
  const total = se.reduce((n, s) => n + s.chars, 0);
  const r6 = (n: number) => Math.round(n * 1e6) / 1e6;
  const at = (editionId: string, fraction: number, locator: Record<string, unknown> = {}) => ({
    ...prog(editionId, fraction),
    locator: { editionId, ...locator },
  });

  it('knows front and back matter', () => {
    expect(se.filter(isMatter).map((s) => s.label)).toEqual([
      'Titlepage',
      'Imprint',
      'List of Illustrations',
      'Colophon',
      'Uncopyright',
    ]);
    expect(
      isMatter({ href: 'pg-license.xhtml', chars: 1, label: 'The Full Project Gutenberg License' }),
    ).toBe(true);
    expect(
      isMatter({ href: 'epigraph.xhtml', chars: 1, label: 'All in the Golden Afternoon' }),
    ).toBe(false);
  });

  it('a finished audiobook lands at the end of the last chapter, not in the back matter', () => {
    // Chapters not named like the ebook's documents (e.g. "Track 3"): conversion by fraction of the body.
    const tracks = [
      { index: 0, title: 'Track 1', startMs: 0, endMs: 600_000 },
      { index: 1, title: 'Track 2', startMs: 600_000, endMs: 1_200_000 },
    ];
    const j = computeJump({
      reading: at('e', 0.2, { href: 'epub/text/chapter-1.xhtml' }),
      listening: at('a', 1, { audioMs: 1_200_000 }),
      ebook: { id: 'e', spine: se },
      audiobook: { id: 'a', durationMs: 1_200_000, chapters: tracks },
    });
    expect(j).toEqual({
      from: 'audiobook',
      to: 'ebook',
      label: 'III: A Caucus-Race and a Long Tale',
      locator: { editionId: 'e', fraction: r6(31_000 / total), href: 'epub/text/chapter-3.xhtml' },
      at: { href: 'epub/text/chapter-3.xhtml', within: 1 },
    });
  });

  it('maps a narration of some chapters by chapter name', () => {
    // A narration of chapter 3 only, finished; reading early in chapter 2.
    const ch3 = [
      { index: 0, title: 'III: A Caucus-Race and a Long Tale', startMs: 0, endMs: 600_000 },
    ];
    const audiobook = { id: 'a', durationMs: 600_000, chapters: ch3 };
    const j = computeJump({
      reading: at('e', 12_000 / total, { href: 'epub/text/chapter-2.xhtml' }),
      listening: at('a', 1, { audioMs: 600_000 }),
      ebook: { id: 'e', spine: se },
      audiobook,
    });
    expect(j?.label).toBe('III: A Caucus-Race and a Long Tale');
    expect(j?.locator).toEqual({
      editionId: 'e',
      fraction: r6(31_000 / total),
      href: 'epub/text/chapter-3.xhtml',
    });

    // Read further into chapter 3 than you listened: offer the audiobook at that place.
    expect(
      computeJump({
        reading: at('e', 30_500 / total, { href: 'epub/text/chapter-3.xhtml' }),
        listening: at('a', 0.5, { audioMs: 300_000 }),
        ebook: { id: 'e', spine: se },
        audiobook,
      })?.locator,
    ).toEqual({ editionId: 'a', fraction: 30_500 / total, audioMs: 570_000 });
    // Reading at the end of chapter 3 and the narration finished: the same place, no jump.
    expect(
      computeJump({
        reading: at('e', 30_900 / total, { href: 'epub/text/chapter-3.xhtml' }),
        listening: at('a', 1, { audioMs: 600_000 }),
        ebook: { id: 'e', spine: se },
        audiobook,
      }),
    ).toBeUndefined();
  });

  it('jumps within the chapter by fraction, not back to its start', () => {
    const ch3 = [
      { index: 0, title: 'III: A Caucus-Race and a Long Tale', startMs: 0, endMs: 600_000 },
    ];
    const j = computeJump({
      reading: at('e', 21_500 / total, { href: 'epub/text/chapter-3.xhtml' }),
      listening: at('a', 0.8, { audioMs: 480_000 }),
      ebook: { id: 'e', spine: se },
      audiobook: { id: 'a', durationMs: 600_000, chapters: ch3 },
    });
    expect(j).toEqual({
      from: 'audiobook',
      to: 'ebook',
      label: 'III: A Caucus-Race and a Long Tale',
      locator: { editionId: 'e', fraction: r6(29_000 / total) },
      at: { href: 'epub/text/chapter-3.xhtml', within: 0.8 },
    });
  });

  it('names the chapter you read in, even at its very end', () => {
    const two = [
      { index: 0, title: 'II: The Pool of Tears', startMs: 0, endMs: 600_000 },
      { index: 1, title: 'III: A Caucus-Race and a Long Tale', startMs: 600_000, endMs: 1_200_000 },
    ];
    // The reader's fraction can run past the end of the chapter it names (it measures differently).
    const j = computeJump({
      reading: at('e', 0.99, { href: 'epub/text/chapter-2.xhtml' }),
      listening: at('a', 0.05, { audioMs: 60_000 }),
      ebook: { id: 'e', spine: se },
      audiobook: { id: 'a', durationMs: 1_200_000, chapters: two },
    });
    expect(j).toEqual({
      from: 'ebook',
      to: 'audiobook',
      label: 'II: The Pool of Tears',
      locator: { editionId: 'a', fraction: 0.99, audioMs: 599_999 },
    });
  });

  it('offers no audiobook jump for reading the audiobook doesn’t cover', () => {
    const ch3 = [
      { index: 0, title: 'III: A Caucus-Race and a Long Tale', startMs: 0, endMs: 600_000 },
    ];
    expect(
      computeJump({
        reading: at('e', 34_500 / total, { href: 'epub/text/colophon.xhtml' }),
        listening: at('a', 0.1, { audioMs: 60_000 }),
        ebook: { id: 'e', spine: se },
        audiobook: { id: 'a', durationMs: 600_000, chapters: ch3 },
      }),
    ).toBeUndefined();
  });
});
