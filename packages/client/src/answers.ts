/**
 * Answers to flashcards on their way to the server, for the web app and the Android app. Each gets an id here, so
 * that one whose reply got lost can be sent again and still counts once, and Undo takes back exactly that one, whatever
 * other devices did since.
 */
import type { Card, Rating, ReviewResponse, UndoRequest } from '@carrel/shared';
import type { Moment, ServerClock } from './clock.js';
import type { CarrelClient } from './index.js';

/** From this level on a server knows an answer by its id. An older one counts each time it is sent. */
const KNOWS_IDS = 26;
/** The most a server takes. (The card can have been open since yesterday.) */
const LONGEST_MS = 24 * 3600 * 1000;

interface Sent extends UndoRequest {
  rating: Rating;
  durationMs: number;
  given: Moment;
}

export interface CardAnswersOptions {
  client: Pick<CarrelClient, 'review' | 'undoReview' | 'serverLevel'>;
  clock: ServerClock;
  newId: () => string;
}

const isGone = (e: unknown) => (e as { status?: unknown }).status === 404;

export type CardAnswers = ReturnType<typeof createCardAnswers>;

/** One round of reviewing. (`using` is looked at each time: the app can sign in anew meanwhile.) */
export function createCardAnswers(using: CardAnswersOptions) {
  /** What arrived, the last one at the end. */
  const arrived: UndoRequest[] = [];
  /** Sent, but nobody knows whether it arrived. */
  let unsure: Sent | undefined;

  const named = ({ reviewId, cardId }: UndoRequest) => ({ reviewId, cardId });
  /** They answer differently now, or go back: that one must not count. */
  const withdraw = async () => {
    if (unsure && (using.client.serverLevel() ?? 0) >= KNOWS_IDS)
      await using.client.undoReview(named(unsure)).catch((e: unknown) => {
        if (!isGone(e)) throw e;
      });
    unsure = undefined;
  };

  return {
    /** The same answer to the same card once more, after an error, is that same answer. */
    async answer(
      cardId: string,
      rating: Rating,
      durationMs: number,
      deckId?: string,
    ): Promise<ReviewResponse> {
      if (unsure?.cardId === cardId && unsure.rating !== rating) await withdraw();
      if (unsure?.cardId !== cardId)
        unsure = {
          reviewId: using.newId(),
          cardId,
          rating,
          durationMs: Math.min(Math.max(0, Math.round(durationMs)), LONGEST_MS),
          given: using.clock.now(),
        };
      const it = unsure!;
      const reply = await using.client.review(cardId, {
        rating,
        durationMs: it.durationMs,
        id: it.reviewId,
        answeredAt: new Date(using.clock.timeOf(it.given)).toISOString(),
        ...(deckId ? { deckId } : {}),
      });
      unsure = undefined;
      arrived.push(named(it));
      return reply;
    },
    /** Take back the last answer of this round. Returns its card, or nothing if there is no answer left. */
    async undo(): Promise<Card | undefined> {
      await withdraw();
      const last = arrived.at(-1);
      if (!last) return undefined;
      try {
        const { card } = await using.client.undoReview(last);
        arrived.pop();
        return card;
      } catch (e) {
        // The card is gone, and its answers with it: next time it's about the one before. After any other error it's
        // this one again, and twice does no harm.
        if (isGone(e)) arrived.pop();
        throw e;
      }
    },
  };
}

/** A random id (UUID version 4). `crypto.randomUUID` is only there on https, and Carrel can be on plain http. */
export function newAnswerId(): string {
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6]! & 0x0f) | 0x40;
  b[8] = (b[8]! & 0x3f) | 0x80;
  const hex = [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
  return hex.replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5');
}
