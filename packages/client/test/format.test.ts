import { describe, expect, it } from 'vite-plus/test';
import {
  ago,
  authorLine,
  clock,
  dueLabel,
  fileSize,
  hoursMinutes,
  nextDueCaption,
} from '../src/index.js';

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
/** A Monday, at ten in the morning where this runs. */
const NOW = new Date(2026, 11, 7, 10).getTime();
const at = (ms: number) => new Date(NOW + ms).toISOString();

describe('texts that both apps show', () => {
  it.each([
    [0, '0:00'],
    [112_900, '1:52'],
    [623_000, '10:23'],
    [3_730_000, '1:02:10'],
  ])('a time in a recording: %i ms is %s', (ms, text) => expect(clock(ms)).toBe(text));

  it.each([
    [0, '0 KB'],
    [10, '1 KB'],
    [6 * 1024, '6 KB'],
    [1024 ** 2 - 1, '1 MB'],
    [2.44 * 1024 ** 2, '2.4 MB'],
    [412.4 * 1024 ** 2, '412 MB'],
    [1.4 * 1024 ** 3, '1.4 GB'],
    [57.4 * 1024 ** 3, '57 GB'],
  ])('a size: %d bytes is %s', (bytes, text) => expect(fileSize(bytes)).toBe(text));

  it.each([
    [10_000, '1 min'],
    [59.6 * MIN, '1 h'],
    [65 * MIN, '1 h 5 min'],
  ])('time left: %d ms is %s', (ms, text) => expect(hoursMinutes(ms)).toBe(text));

  it.each([
    [20_000, 'just now'],
    [MIN, '1 minute ago'],
    [59.7 * MIN, '1 hour ago'],
    [5 * HOUR, '5 hours ago'],
    [23.8 * HOUR, 'yesterday'],
    [DAY, 'yesterday'],
    [6 * DAY, '6 days ago'],
    [40 * DAY, 'Oct 28, 2026'],
  ])('%d ms before now is %s', (ms, text) => expect(ago(at(-ms), NOW)).toBe(text));

  it.each([
    [0, 'Now', 'due now'],
    [20_000, 'In 1 minute', 'next due in 1 minute'],
    [10 * MIN, 'In 10 minutes', 'next due in 10 minutes'],
    [5 * HOUR, 'In 5 hours', 'next due in 5 hours'],
    // By the calendar, not by 24 hours.
    [15 * HOUR, 'Tomorrow', 'next due tomorrow'],
    [37 * HOUR, 'Tomorrow', 'next due tomorrow'],
    [39 * HOUR, 'In 2 days', 'next due in 2 days'],
    [21 * DAY, 'Dec 28', 'next due Dec 28'],
  ])('a card that comes back in %d ms: %s, %s', (ms, label, caption) => {
    expect(dueLabel(at(ms), NOW)).toBe(label);
    expect(nextDueCaption(at(ms), NOW)).toBe(caption);
  });

  it('names everyone who wrote a book, and nobody if that isn’t known', () => {
    expect(authorLine([{ name: 'Ann Example' }, { name: 'Bo Example' }])).toBe(
      'Ann Example, Bo Example',
    );
    expect(authorLine([])).toBe('');
  });
});
