/**
 * Answers to flashcards on their way to the server, for the web app and the Android app. Each gets an id here, so
 * that one whose reply got lost can be sent again and still counts once, and Undo takes back exactly that one, whatever
 * other devices did since. The one that nobody knows the fate of is also kept on the device, in case the app is closed.
 */
import type { Card, Rating, ReviewNextResponse, ReviewResponse, UndoRequest } from '@carrel/shared';
import type { Moment, ServerClock } from './clock.js';
import type { CarrelClient } from './index.js';

/** From this level on a server knows an answer by its id. An older one counts each time it is sent. */
const KNOWS_IDS = 26;
/** The most a server takes. (The card can have been open since yesterday.) */
const LONGEST_MS = 24 * 3600 * 1000;

/** An answer that was sent, but nobody knows whether it arrived. */
export interface UnsureAnswer extends UndoRequest {
  userId: string;
  rating: Rating;
  durationMs: number;
  given: Moment;
  /** It must not count any more, but the server hasn't confirmed that yet. */
  withdrawn?: true;
}

/** Where the device keeps the one answer it isn't sure of. (Without room for it, it lasts as long as the page.) */
export interface AnswerStore {
  get(): UnsureAnswer | null | Promise<UnsureAnswer | null>;
  set(answer: UnsureAnswer | null): void | Promise<void>;
}

export interface CardAnswersOptions {
  client: Pick<CarrelClient, 'review' | 'reviewNext' | 'undoReview' | 'serverLevel'>;
  clock: ServerClock;
  newId: () => string;
  /** Whose answers these are. One that someone else left on the device is never sent as theirs. */
  userId: string;
  store: AnswerStore;
}

const codeOf = (e: unknown) => (e as { code?: unknown }).code;
const isGone = (e: unknown) => codeOf(e) === 'not_found';
/** Carrel itself said no, and will the next time too. (Not something between it and the device.) */
const isRefused = (e: unknown) =>
  ['not_found', 'other_answer', 'invalid_request'].includes(codeOf(e) as string);

export type CardAnswers = ReturnType<typeof createCardAnswers>;

/** One round of reviewing. (`using` is looked at each time: the app can sign in anew meanwhile.) */
export function createCardAnswers(using: CardAnswersOptions) {
  /** What arrived, the last one at the end. Without its id if the server didn't say it knows it by that. */
  const arrived: (UndoRequest | undefined)[] = [];
  let unsure: UnsureAnswer | undefined;
  let looked = false;

  /** One thing at a time, in the order asked for: each starts from what the one before it made sure of. */
  let last: Promise<unknown> = Promise.resolve();
  const inTurn = <T>(act: () => Promise<T>): Promise<T> => {
    const mine = last.then(act);
    last = mine.catch(() => {});
    return mine;
  };

  const knowsIds = () => (using.client.serverLevel() ?? 0) >= KNOWS_IDS;
  const named = ({ reviewId, cardId }: UndoRequest) => ({ reviewId, cardId });

  /** What an earlier round left, once. */
  const look = async () => {
    if (looked) return;
    const left = await using.store.get();
    looked = true;
    if (left?.userId === using.userId && left.reviewId && left.cardId && left.given)
      unsure ??= left;
  };
  const keep = async (it: UnsureAnswer) => {
    unsure = it;
    // (The timer starts anew with the app.)
    const { ticks: _, ...given } = it.given;
    await using.store.set({ ...it, given });
  };
  /** The server has it, or never will. */
  const settled = async (it: UnsureAnswer) => {
    if (unsure?.reviewId === it.reviewId) unsure = undefined;
    // (Another tab can have left another one meanwhile.)
    if ((await using.store.get())?.reviewId === it.reviewId) await using.store.set(null);
  };

  const send = async (it: UnsureAnswer, deckId?: string): Promise<ReviewResponse> => {
    try {
      const reply = await using.client.review(it.cardId, {
        rating: it.rating,
        durationMs: it.durationMs,
        id: it.reviewId,
        answeredAt: new Date(using.clock.timeOf(it.given)).toISOString(),
        ...(deckId ? { deckId } : {}),
      });
      await settled(it);
      return reply;
    } catch (e) {
      if (isRefused(e)) await settled(it);
      throw e;
    }
  };
  /** They answer differently now, or go back: that one must not count. Until that is sure, nothing else is sent. */
  const withdraw = async (it: UnsureAnswer) => {
    if (knowsIds()) {
      if (!it.withdrawn) await keep({ ...it, withdrawn: true });
      await using.client.undoReview(named(it)).catch((e: unknown) => {
        if (!isRefused(e)) throw e;
      });
    }
    await settled(it);
  };
  /** Make sure of an answer whose card isn't shown any more: they gave it, so it counts, unless they took it back. */
  const settle = async (it: UnsureAnswer) => {
    if (it.withdrawn || !knowsIds()) return withdraw(it);
    await send(it).catch((e: unknown) => {
      if (!isRefused(e)) throw e;
    });
  };

  return {
    /** The next card, for when a round starts, after Undo, and when an answer didn't bring one along. */
    next: (deckId?: string): Promise<ReviewNextResponse> =>
      inTurn(async () => {
        await look();
        // (First, because it also tells the server's level.)
        const reply = await using.client.reviewNext(deckId);
        if (!unsure) return reply;
        await settle(unsure);
        return using.client.reviewNext(deckId);
      }),
    /**
     * The same answer to the same card once more, after an error, is that same answer. When this resolves it counts,
     * and the card must not be answered again until the server brings it once more.
     */
    answer: (
      cardId: string,
      rating: Rating,
      durationMs: number,
      deckId?: string,
    ): Promise<ReviewResponse> =>
      inTurn(async () => {
        await look();
        if (unsure && unsure.cardId !== cardId) await settle(unsure);
        else if (unsure && (unsure.withdrawn || unsure.rating !== rating)) await withdraw(unsure);
        for (;;) {
          const again = unsure;
          const it = again ?? {
            userId: using.userId,
            reviewId: using.newId(),
            cardId,
            rating,
            durationMs: Math.min(Math.max(0, Math.round(durationMs)), LONGEST_MS),
            given: using.clock.now(),
          };
          if (!again) await keep(it);
          const reply = await send(it, deckId);
          // Taken back meanwhile, in another tab. But they want it to count, so it is a new one.
          if (again && reply.review?.undone) continue;
          arrived.push(reply.review && named(it));
          return reply;
        }
      }),
    /** Take back the last answer of this round. Returns its card, or nothing if there is no answer left. */
    undo: (): Promise<Card | undefined> =>
      inTurn(async () => {
        if (unsure) await withdraw(unsure);
        if (!arrived.length) return undefined;
        try {
          // (Without a name it's the last one that a server got without one.)
          const { card } = await using.client.undoReview(arrived.at(-1) ?? {});
          arrived.pop();
          return card;
        } catch (e) {
          // The card is gone, and its answers with it: next time it's about the one before. After any other error it's
          // this one again, and twice does no harm.
          if (isGone(e)) arrived.pop();
          throw e;
        }
      }),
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
