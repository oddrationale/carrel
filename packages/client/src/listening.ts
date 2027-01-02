/** What the web and Android players do alike with skips, pauses and jumps. Positions are ms of the whole audiobook. */

export const SKIP_CHOICES = [10, 15, 30, 45, 60] as const;

/** A kept skip length, in seconds. */
export function skipSeconds(kept: unknown): number {
  const s = Number(kept);
  return (SKIP_CHOICES as readonly number[]).includes(s) ? s : 30;
}

/** Where they paused, and when (by this device's clock). */
export interface Pause {
  ms: number;
  at: number;
}

const MINUTE = 60_000;
/** [paused at least this long, starts this much earlier] */
const REWINDS = [
  [24 * 60 * MINUTE, 30_000],
  [60 * MINUTE, 20_000],
  [10 * MINUTE, 10_000],
  [MINUTE, 5_000],
] as const;

/**
 * Where to go on after a pause: a little earlier, the longer it was. Only from the place they paused at (else
 * they chose another one), and never before one of `starts` (of the chapter and of the file). Not again while a
 * place is `held`: the one they were at before going back, kept until they are past it or choose another.
 */
export function resumeAt(
  pause: Pause | null,
  positionMs: number,
  now: number,
  starts: readonly number[],
  held: number | null = null,
): number {
  if (held !== null || !pause || Math.abs(positionMs - pause.ms) > 1500) return positionMs;
  const back = REWINDS.find(([after]) => now - pause.at >= after)?.[1];
  if (!back) return positionMs;
  const floor = starts.reduce((f, s) => (s <= positionMs && s > f ? s : f), 0);
  return Math.max(floor, positionMs - back);
}

/** Whether they went there: playing doesn't get that far in that time. */
export function isJump(fromMs: number, toMs: number, playedMs: number): boolean {
  const JUMP = 4000;
  return Math.abs(toMs - fromMs) > JUMP && Math.abs(toMs - fromMs - playedMs) > JUMP;
}

/** A move from one place to another, newest first in a list. */
export interface PlayerJump {
  from: number;
  to: number;
  at: number;
}

/** Jumps this soon after each other are one: a run of skips, or looking for the right spot. */
const RUN_MS = 15_000;
/** Nearer than this isn't worth going back to. */
const FAR_MS = 60_000;
const KEPT = 5;

const far = (j: PlayerJump) => Math.abs(j.to - j.from) >= FAR_MS;

export function addJump(
  list: readonly PlayerJump[],
  from: number,
  to: number,
  now: number,
): PlayerJump[] {
  const [last, ...older] = list;
  const run = last && now - last.at < RUN_MS;
  const head = { from: Math.round(run ? last.from : from), to: Math.round(to), at: now };
  const rest = (run ? older : list).filter(
    // (One place is listed once.)
    (j) => far(j) && !(far(head) && Math.abs(j.from - head.from) < FAR_MS / 2),
  );
  return [head, ...rest.slice(0, far(head) ? KEPT - 1 : KEPT)];
}

/** The places to go back to. */
export const earlierPlaces = (list: readonly PlayerJump[]): number[] =>
  list.filter(far).map((j) => j.from);
