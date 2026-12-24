import { readdirSync } from 'node:fs';
import { describe, expect, it } from 'vite-plus/test';
import { inParts, secondsOf } from './parts.js';

const files = readdirSync(import.meta.dirname, { recursive: true, encoding: 'utf8' })
  .filter((f) => f.endsWith('.test.ts'))
  .map((f) => `test/${f}`);
const sorted = (list: string[]) => [...list].sort();

describe('the parts that CI runs the tests in', () => {
  it.each([1, 2, 3, 4, 5, 8])('have every file exactly once, also new ones, in %i', (count) => {
    const all = [...files, 'test/brand-new.test.ts', 'test/deeper/access.test.ts'];
    const parts = inParts(all, count);
    expect(parts).toHaveLength(count);
    expect(sorted(parts.flat())).toEqual(sorted(all));
    for (const part of parts) expect(part.length).toBeGreaterThan(0);
  });

  it('are the same on every runner, whatever order it finds the files in', () => {
    expect(inParts([...files].reverse(), 4)).toEqual(inParts(files, 4));
  });

  it.each([4, 5])('take about as long, in %i', (count) => {
    const times = inParts(files, count).map((part) =>
      part.reduce((sum, f) => sum + secondsOf(f), 0),
    );
    expect(Math.max(...times) - Math.min(...times)).toBeLessThan(10);
  });
});
