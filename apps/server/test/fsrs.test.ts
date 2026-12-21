import { describe, expect, it } from 'vite-plus/test';
import { AGAIN_STEP_MS, newSchedule, previewIntervals, schedule, State } from '../src/lib/fsrs.js';
import { formatInterval, hasRetention } from '@carrel/shared';

const now = new Date('2026-03-01T09:00:00Z');

describe('formatInterval', () => {
  it.each([
    [10 * 60_000, '10 min'],
    [59 * 60_000, '59 min'],
    [5 * 3600_000, '5 h'],
    [86400_000, '1 day'],
    [3 * 86400_000, '3 days'],
    [6 * 86400_000, '6 days'],
    [62 * 86400_000, '2 mo'],
    [540 * 86400_000, '1.5 yr'],
  ])('%i ms -> %s', (ms, label) => expect(formatInterval(ms)).toBe(label));
});

describe('FSRS wrapper', () => {
  it('shows interval labels for a new card, Again = 10 min', () => {
    const p = previewIntervals(newSchedule(now), now);
    expect(p.labels.again).toBe('10 min');
    expect(p.ms.again).toBe(AGAIN_STEP_MS);
    expect(p.ms.hard).toBeGreaterThanOrEqual(86400_000);
    expect(p.ms.good).toBeGreaterThan(p.ms.hard);
    expect(p.ms.easy).toBeGreaterThan(p.ms.good);
    // deterministic (no fuzz)
    expect(previewIntervals(newSchedule(now), now)).toEqual(p);
    expect(p.labels).toEqual({ again: '10 min', hard: '2 days', good: '3 days', easy: '8 days' });
  });

  it('Again makes the card due in 10 minutes as a learning card', () => {
    const s = schedule(newSchedule(now), 'again', now);
    expect(s.due.getTime() - now.getTime()).toBe(10 * 60_000);
    expect(s.state).toBe(State.Learning);
    expect(s.lastReview).toEqual(now);
  });

  it('Again on a review card relearns in 10 minutes and counts a lapse', () => {
    const good = schedule(newSchedule(now), 'good', now);
    expect(good.state).toBe(State.Review);
    const later = good.due;
    const again = schedule(good, 'again', later);
    expect(again.state).toBe(State.Relearning);
    expect(again.due.getTime() - later.getTime()).toBe(10 * 60_000);
    expect(again.lapses).toBe(1);
  });

  it('a card that came back after Again offers 10 min again and graduates on Good', () => {
    const a = schedule(newSchedule(now), 'again', now);
    const back = a.due;
    const p = previewIntervals(a, back);
    expect(p.labels.again).toBe('10 min');
    const g = schedule(a, 'good', back);
    expect(g.state).toBe(State.Review);
    expect(g.due.getTime()).toBeGreaterThan(back.getTime() + 86400_000 - 1);
  });

  it('intervals grow after successful reviews', () => {
    const g1 = schedule(newSchedule(now), 'good', now);
    const g2 = schedule(g1, 'good', g1.due);
    expect(g2.due.getTime() - g1.due.getTime()).toBeGreaterThan(g1.due.getTime() - now.getTime());
  });
});

describe('hasRetention', () => {
  it('shows a real 0% but not a missing figure', () => {
    expect(hasRetention({ retention30d: 0, retentionSamples: 0 })).toBe(false);
    expect(hasRetention({ retention30d: 0, retentionSamples: 4 })).toBe(true);
    expect(hasRetention({ retention30d: 0.9, retentionSamples: 10 })).toBe(true);
  });

  it('falls back to hiding 0 for older servers', () => {
    expect(hasRetention({ retention30d: 0 })).toBe(false);
    expect(hasRetention({ retention30d: 0.5 })).toBe(true);
  });
});
