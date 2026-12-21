import { describe, expect, it } from 'vite-plus/test';
import { planParts, type TimedChapter } from '../src/worker/audiobook-parts.js';

const H = 3600_000;

/** Chapters of the given lengths in hours, laid end to end. */
function chapters(...hours: number[]): TimedChapter[] {
  let t = 0;
  return hours.map((h, i) => {
    const c = { title: `Chapter ${i + 1}`, startMs: t, endMs: t + h * H };
    t += h * H;
    return c;
  });
}

const spans = (plan: ReturnType<typeof planParts>) =>
  plan.map((p) => [p.first, p.last, (p.endMs - p.startMs) / H]);

describe('planParts', () => {
  it('keeps a book under the limit in one part', () => {
    expect(spans(planParts(chapters(2, 3, 2.5), 8 * H))).toEqual([[0, 2, 7.5]]);
    expect(planParts([], 8 * H)).toEqual([]);
  });

  it('cuts at chapter starts into roughly equal parts under the limit', () => {
    // 51.7 hours in ~1-hour chapters: 7 parts of about 7.4 hours.
    const book = chapters(...Array.from({ length: 52 }, (_, i) => (i === 51 ? 0.7 : 1)));
    const plan = planParts(book, 8 * H);
    expect(plan).toHaveLength(7);
    expect(plan[0]!.first).toBe(0);
    expect(plan.at(-1)!.last).toBe(51);
    for (const [k, p] of plan.entries()) {
      expect(p.endMs - p.startMs).toBeLessThanOrEqual(8 * H);
      if (k) expect(p.first).toBe(plan[k - 1]!.last + 1); // no chapter lost or repeated
    }
  });

  it('adds parts when uneven chapters make a share too long', () => {
    const plan = planParts(chapters(1, 7, 1, 7), 8 * H);
    expect(spans(plan)).toEqual([
      [0, 1, 8],
      [2, 3, 8],
    ]);
    expect(spans(planParts(chapters(6, 1, 6, 1, 6), 8 * H))).toEqual([
      [0, 1, 7],
      [2, 2, 6],
      [3, 4, 7],
    ]);
  });

  it('gives a chapter longer than the limit a part of its own', () => {
    expect(spans(planParts(chapters(1, 10, 1), 8 * H))).toEqual([
      [0, 0, 1],
      [1, 1, 10],
      [2, 2, 1],
    ]);
  });
});
