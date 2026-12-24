import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vite-plus/test';
import { KEPT, keep, line, whatFailed } from '../src/live/report.js';

it('takes what failed out of everything that the look at the server says', () => {
  const text = [
    line('pass', 'healthz', 'ok'),
    line('FAIL', 'ebook', 'Timeout 40000ms exceeded. (40.1 s) [1a2b3c4d]'),
    line('skip', 'fixed-layout ebook', ''),
    'note  another book’s place changed meanwhile, …',
    line('FAIL', 'saved places', ''),
    '',
    'FAILED: 2 of 15, 1 skipped, in 130 s.',
    `${KEPT}the screenshots and all of this are in /x`,
    '',
  ].join('\n');
  expect(whatFailed(text)).toEqual([
    'ebook: Timeout 40000ms exceeded. (40.1 s) [1a2b3c4d]',
    'saved places',
    'Kept: the screenshots and all of this are in /x',
  ]);
  expect(whatFailed('')).toEqual([]);
});

it('keeps the screenshots of a failed look where the next one leaves them alone', () => {
  const dir = mkdtempSync(join(tmpdir(), 'carrel-look-'));
  try {
    const shots = join(dir, 'live-check');
    const kept = ['2026-12-24T01:02:03Z', '2026-12-24T01:05:00Z'].map((time, i) => {
      mkdirSync(shots);
      writeFileSync(join(shots, 'ebook.png'), `${i}`);
      return keep(shots, ['FAIL  ebook', 'FAILED'], new Date(time));
    });
    expect(kept[0]).toBe(join(dir, 'live-check-failed/2026-12-24T01-02-03'));
    expect(existsSync(shots)).toBe(false);
    for (const [i, folder] of kept.entries()) {
      expect(readFileSync(join(folder, 'ebook.png'), 'utf8')).toBe(`${i}`);
      expect(readFileSync(join(folder, 'report.txt'), 'utf8')).toBe('FAIL  ebook\nFAILED\n');
    }
  } finally {
    rmSync(dir, { recursive: true });
  }
});
