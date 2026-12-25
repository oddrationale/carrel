import { afterEach, beforeEach, expect, test, vi } from 'vite-plus/test';
import { SCREEN_IDLE_MS, screenAwake } from '../src/screen-awake.js';

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

function open() {
  const held: boolean[] = [];
  const screen = screenAwake((on) => held.push(on));
  screen.shown(true);
  return { screen, held, on: () => held.at(-1) };
}
const wait = (ms: number) => vi.advanceTimersByTime(ms);

test('stays on for 10 minutes after the last touch', () => {
  const { screen, held, on } = open();
  expect(SCREEN_IDLE_MS).toBe(600_000);
  wait(SCREEN_IDLE_MS - 1);
  screen.touched();
  wait(SCREEN_IDLE_MS - 1);
  expect(held).toEqual([true]);
  wait(1);
  expect(held).toEqual([true, false]);
  screen.touched();
  expect(on()).toBe(true);
});

test('stays on while read along plays, and 10 minutes after it pauses', () => {
  const { screen, on } = open();
  screen.playing(true);
  wait(SCREEN_IDLE_MS * 10);
  screen.touched();
  wait(SCREEN_IDLE_MS * 10);
  expect(on()).toBe(true);
  screen.playing(false);
  wait(SCREEN_IDLE_MS - 1);
  expect(on()).toBe(true);
  wait(1);
  expect(on()).toBe(false);
  // Play again, from the headphones: no touch needed.
  screen.playing(true);
  expect(on()).toBe(true);
});

test('lets go at once when the book is no longer in front, and starts again when it is', () => {
  const { screen, held, on } = open();
  screen.shown(false);
  expect(on()).toBe(false);
  screen.touched();
  screen.playing(true);
  screen.playing(false);
  wait(SCREEN_IDLE_MS);
  expect(held).toEqual([true, false]);
  screen.shown(true);
  wait(SCREEN_IDLE_MS - 1);
  expect(on()).toBe(true);
  wait(1);
  expect(on()).toBe(false);
});
