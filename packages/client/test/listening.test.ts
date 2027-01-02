import { describe, expect, it } from 'vite-plus/test';
import {
  addJump,
  earlierPlaces,
  isJump,
  resumeAt,
  skipSeconds,
  type PlayerJump,
} from '../src/listening';

const MIN = 60_000;

describe('going on after a pause', () => {
  const after = (paused: number, starts: number[] = [0]) =>
    resumeAt({ ms: 100_000, at: 0 }, 100_000, paused, starts);

  it('starts earlier the longer the pause was', () => {
    expect(after(30_000)).toBe(100_000);
    expect(after(2 * MIN)).toBe(95_000);
    expect(after(20 * MIN)).toBe(90_000);
    expect(after(5 * 60 * MIN)).toBe(80_000);
    expect(after(48 * 60 * MIN)).toBe(70_000);
  });

  it('never goes before the chapter or the file', () => {
    expect(after(48 * 60 * MIN, [0, 90_000, 200_000])).toBe(90_000);
    expect(resumeAt({ ms: 3000, at: 0 }, 3000, 48 * 60 * MIN, [0])).toBe(0);
  });

  it('does not go back again while a place is still held', () => {
    expect(resumeAt({ ms: 100_000, at: 0 }, 99_000, 48 * 60 * MIN, [0], 100_000)).toBe(99_000);
  });

  it('leaves a place they chose during the pause alone', () => {
    expect(resumeAt({ ms: 100_000, at: 0 }, 400_000, 48 * 60 * MIN, [0])).toBe(400_000);
    expect(resumeAt(null, 400_000, 48 * 60 * MIN, [0])).toBe(400_000);
  });
});

describe('jumps', () => {
  it('are told from playing on', () => {
    expect(isJump(0, 500, 500)).toBe(false);
    expect(isJump(0, 30_000, 30_000)).toBe(false);
    expect(isJump(100_000, 90_000, 500)).toBe(true);
    expect(isJump(100_000, 130_000, 500)).toBe(true);
  });

  it('count a run of skips as one, from where it began', () => {
    let list: PlayerJump[] = [];
    for (let i = 0; i < 4; i++)
      list = addJump(list, 100_000 + i * 30_000, 130_000 + i * 30_000, i * 1000);
    expect(earlierPlaces(list)).toEqual([100_000]);
  });

  it('leave out one skip, and a run that came back', () => {
    const one = addJump([], 100_000, 70_000, 0);
    expect(earlierPlaces(one)).toEqual([]);
    const there = addJump([], 100_000, 900_000, 0);
    expect(earlierPlaces(addJump(there, 900_000, 100_000, 5000))).toEqual([]);
  });

  it('keep the last five places, newest first, each once', () => {
    let list: PlayerJump[] = [];
    for (let i = 1; i <= 8; i++) list = addJump(list, i * 1e6, i * 1e6 + 500_000, i * MIN);
    list = addJump(list, 10, 20_000, 20 * MIN);
    expect(earlierPlaces(list)).toEqual([8e6, 7e6, 6e6, 5e6, 4e6]);
    list = addJump(list, 5e6 + 1000, 90e6, 30 * MIN);
    expect(earlierPlaces(list)).toEqual([5e6 + 1000, 8e6, 7e6, 6e6, 4e6]);
  });
});

it('skips 30 seconds unless another length was chosen', () => {
  expect(skipSeconds(null)).toBe(30);
  expect(skipSeconds('15')).toBe(15);
  expect(skipSeconds('7')).toBe(30);
});
