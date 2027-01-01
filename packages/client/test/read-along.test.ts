import { describe, expect, it } from 'vite-plus/test';
import { spanFrom } from '../src/read-along.js';

const span = (startMs: number, endMs: number) => ({ href: 'a.xhtml', para: 0, startMs, endMs });

describe('where the text goes for a place in the audio', () => {
  const spans = [span(26_000, 30_000), span(30_000, 34_000), span(40_000, 45_000)];

  it('is the span being spoken', () => {
    expect(spanFrom(spans, 26_000)).toBe(0);
    expect(spanFrom(spans, 33_999)).toBe(1);
  });

  it('is the next span in a stretch that is not synced', () => {
    expect(spanFrom(spans, 0)).toBe(0);
    expect(spanFrom(spans, 36_000)).toBe(2);
  });

  it('is nothing past the end', () => {
    expect(spanFrom(spans, 45_000)).toBeNull();
  });
});
