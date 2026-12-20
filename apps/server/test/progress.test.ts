import { describe, expect, it } from 'vitest';
import { computeJump, shouldAcceptProgress, spineAtFraction, chapterAt, formatClock } from '../src/lib/progress.js';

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
  editionId, locator: { editionId }, fraction, label: '', updatedAt: t('2026-01-01T10:00:00Z'),
});

describe('jump hint (fraction conversion, no alignment)', () => {
  it('maps fractions to spine items and chapters', () => {
    expect(spineAtFraction(spine, 0.05)?.href).toBe('front.xhtml');
    expect(spineAtFraction(spine, 0.3)?.href).toBe('ch1.xhtml');
    expect(spineAtFraction(spine, 0.9)?.label).toBe('Chapter 2');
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
    expect(j).toEqual({ from: 'audiobook', to: 'ebook', label: 'Chapter 2', locator: { editionId: 'e', fraction: 0.6, href: 'ch2.xhtml' } });
  });

  it('offers a jump into the audiobook when you read further', () => {
    const j = computeJump({
      reading: prog('e', 0.75),
      listening: prog('a', 0.1),
      ebook: { id: 'e', spine },
      audiobook: { id: 'a', durationMs: 1_200_000, chapters },
    });
    expect(j).toEqual({ from: 'ebook', to: 'audiobook', label: 'Chapter 2', locator: { editionId: 'a', fraction: 0.75, audioMs: 900_000 } });
  });

  it('stays quiet when the places are close or one is missing', () => {
    const base = { ebook: { id: 'e', spine }, audiobook: { id: 'a', durationMs: 1_200_000, chapters } };
    expect(computeJump({ ...base, reading: prog('e', 0.5), listening: prog('a', 0.505) })).toBeUndefined();
    expect(computeJump({ ...base, reading: prog('e', 0.5) })).toBeUndefined();
  });
});
