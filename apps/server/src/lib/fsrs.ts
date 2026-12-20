/**
 * FSRS wrapper (ts-fsrs). 90% target retention, no fuzz (deterministic intervals).
 * Uses the long-term scheduler for every grade, plus a fixed 10-minute learning step for Again:
 * Again keeps FSRS's memory update (stability/difficulty/lapses) but makes the card due in 10 minutes
 * in the learning (or relearning) state, so it comes back later in the same session.
 */
import {
  createEmptyCard,
  fsrs,
  generatorParameters,
  type Card as FsrsCard,
  type Grade,
} from 'ts-fsrs';
import { formatInterval } from '@carrel/shared';

export const AGAIN_STEP_MS = 10 * 60 * 1000;
export const TARGET_RETENTION = 0.9;

export const State = { New: 0, Learning: 1, Review: 2, Relearning: 3 } as const;
export type StateNum = (typeof State)[keyof typeof State];
export const STATE_NAMES = ['new', 'learning', 'review', 'relearning'] as const;
export type StateName = (typeof STATE_NAMES)[number];

export const RATINGS = { again: 1, hard: 2, good: 3, easy: 4 } as const;
export type RatingName = keyof typeof RATINGS;

const scheduler = fsrs(
  generatorParameters({
    request_retention: TARGET_RETENTION,
    enable_fuzz: false,
    enable_short_term: false,
  }),
);

/** Scheduling fields as stored on a card row. */
export interface Schedule {
  state: number;
  due: Date;
  stability: number;
  difficulty: number;
  scheduledDays: number;
  learningSteps: number;
  reps: number;
  lapses: number;
  lastReview: Date | null;
}

export function newSchedule(now = new Date()): Schedule {
  const c = createEmptyCard(now);
  return fromFsrs(c);
}

function toFsrs(s: Schedule): FsrsCard {
  const base = createEmptyCard(s.due);
  return {
    ...base,
    due: s.due,
    stability: s.stability,
    difficulty: s.difficulty,
    scheduled_days: s.scheduledDays,
    learning_steps: s.learningSteps,
    reps: s.reps,
    lapses: s.lapses,
    state: s.state as FsrsCard['state'],
    last_review: s.lastReview ?? undefined,
  } as FsrsCard;
}

function fromFsrs(c: FsrsCard): Schedule {
  return {
    state: c.state as number,
    due: new Date(c.due),
    stability: c.stability,
    difficulty: c.difficulty,
    scheduledDays: c.scheduled_days,
    learningSteps: c.learning_steps,
    reps: c.reps,
    lapses: c.lapses,
    lastReview: c.last_review ? new Date(c.last_review) : null,
  };
}

/** The schedule a grade would produce, without saving anything. */
export function schedule(s: Schedule, rating: RatingName, now = new Date()): Schedule {
  const grade = RATINGS[rating] as Grade;
  const result = scheduler.next(toFsrs(s), now, grade);
  const next = fromFsrs(result.card);
  if (rating === 'again') {
    const wasReviewing = s.state === State.Review || s.state === State.Relearning;
    next.state = wasReviewing ? State.Relearning : State.Learning;
    next.due = new Date(now.getTime() + AGAIN_STEP_MS);
    next.scheduledDays = 0;
  }
  next.lastReview = now;
  return next;
}

export interface IntervalPreview {
  ms: Record<RatingName, number>;
  labels: Record<RatingName, string>;
}

/** Interval each grade would give, computed before grading (for the grade buttons). */
export function previewIntervals(s: Schedule, now = new Date()): IntervalPreview {
  const ms = {} as Record<RatingName, number>;
  const labels = {} as Record<RatingName, string>;
  for (const r of Object.keys(RATINGS) as RatingName[]) {
    const next = schedule(s, r, now);
    ms[r] = next.due.getTime() - now.getTime();
    labels[r] = formatInterval(ms[r]);
  }
  return { ms, labels };
}

export function stateName(state: number): StateName {
  return STATE_NAMES[state] ?? 'new';
}
