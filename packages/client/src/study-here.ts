/**
 * Flashcards on a device: from the server's last word on all of them, the answers that it didn't have then, and the
 * time follows what a review and the lists of decks need. The server does the same and decides: the dates here are a
 * forecast, right unless another device had a say too. The test holds the two against each other.
 */
import {
  dayIn,
  formatDurationLabel,
  startOfDay,
  type Card,
  type DeckResponse,
  type DeckSummary,
  type Rating,
  type ReviewNextResponse,
  type StudyCards,
  type StudySummary,
} from '@carrel/shared';
import { previewIntervals, schedule, STATE_NAMES, type Schedule } from '@carrel/shared/schedule';
import { ApiError } from './index.js';

/** An answer that counts, and that the copy doesn't have. */
export interface AnswerHere {
  cardId: string;
  rating: Rating;
  /** By the server's clock, as well as the device knows it */
  at: number;
}

type StudyCard = StudyCards['cards'][number];

const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const isNew = (c: StudyCard) => c.state === 'new';

function plain(card: StudyCard): Card {
  const { memory: _, ...rest } = card;
  return rest;
}

const scheduleOf = (c: StudyCard): Schedule => ({
  ...c.memory,
  state: STATE_NAMES.indexOf(c.state),
  due: new Date(c.due),
  lastReview: c.lastReview ? new Date(c.lastReview) : null,
});

function answered(card: StudyCard, { rating, at }: AnswerHere): StudyCard {
  // (Never before the answer before it, whatever the clocks say.)
  const when = new Date(Math.max(at, Date.parse(card.lastReview ?? card.createdAt)));
  const { state, due, lastReview: _, ...memory } = schedule(scheduleOf(card), rating, when);
  return {
    ...card,
    state: STATE_NAMES[state]!,
    due: due.toISOString(),
    lastReview: when.toISOString(),
    memory,
  };
}

/** `heard`: when the server gave the copy. `answers`: in the order they were given. */
export function studyHere(
  copy: StudyCards,
  heard: number,
  answers: readonly AnswerHere[],
  now: number,
) {
  const at = new Date(now).toISOString();
  const midnight = startOfDay(copy.zone, dayIn(copy.zone, new Date(now)));
  // (On the day of the answer the server knows better: someone can have changed their time zone.)
  const start = midnight.getTime() > heard ? midnight.toISOString() : copy.dayStart;
  const today = copy.today.filter((a) => a.at >= start);
  const byId = new Map(copy.cards.map((c) => [c.id, c]));
  for (const a of answers) {
    const { cardId, rating } = a;
    const card = byId.get(cardId);
    if (!card) continue;
    const next = answered(card, a);
    byId.set(cardId, next);
    const at = next.lastReview!;
    if (at >= start) today.push({ cardId, rating, at, first: isNew(card) });
  }
  const cards = [...byId.values()];
  const firstToday = new Set(today.filter((a) => a.first).map((a) => a.cardId));
  const allowance = Math.max(0, copy.newCardsPerDay - firstToday.size);
  const asked = cards.filter((c) => !c.suspended);
  const seen = asked
    .filter((c) => !isNew(c))
    .sort((a, b) => compare(a.due, b.due) || compare(a.id, b.id));
  const titles = new Map(copy.decks.map((d) => [d.id, d.bookTitle]));

  const cardsOf = new Map(copy.decks.map((d) => [d.id, [] as StudyCard[]]));
  for (const c of cards) cardsOf.get(c.deckId)?.push(c);
  const summaryOf = ({ id, bookId, bookTitle }: StudyCards['decks'][number]): DeckSummary => {
    const all = cardsOf.get(id)!;
    const dues = all.filter((c) => !c.suspended && !isNew(c)).map((c) => c.due);
    const nextDue = dues.sort()[0];
    const fresh = all.filter((c) => !c.suspended && isNew(c)).length;
    return {
      id,
      bookId,
      bookTitle,
      title: `${bookTitle} flashcards`,
      total: all.length,
      due: dues.filter((due) => due <= at).length + Math.min(fresh, allowance),
      new: fresh,
      suspended: all.filter((c) => c.suspended).length,
      ...(nextDue ? { nextDue } : {}),
    };
  };

  /** What a review asks, in its order. */
  const queue = (of: (c: StudyCard) => boolean) => [
    ...seen.filter((c) => c.due <= at && of(c)),
    ...asked.filter((c) => isNew(c) && of(c)).slice(0, allowance),
  ];

  return {
    card(id: string): Card {
      const card = byId.get(id);
      if (!card) throw new ApiError(404, 'not_found', 'Card not found.');
      return plain(card);
    },
    next(deckId?: string): ReviewNextResponse {
      const of = (c?: StudyCard) => !deckId || c?.deckId === deckId || c?.bookId === deckId;
      const waiting = queue(of);
      const [card] = waiting;
      const [first, last] = [new Map<string, Rating>(), new Map<string, Rating>()];
      for (const { cardId, rating } of today) {
        if (!of(byId.get(cardId))) continue;
        if (!first.has(cardId)) first.set(cardId, rating);
        last.set(cardId, rating);
      }
      return {
        item: card
          ? {
              card: plain(card),
              intervals: previewIntervals(scheduleOf(card), new Date(now)).labels,
              bookTitle: titles.get(card.deckId) ?? '',
            }
          : null,
        remaining: waiting.length,
        done: {
          total: first.size,
          firstTry: [...first.values()].filter((r) => r !== 'again').length,
          again: [...last.values()].filter((r) => r === 'again').length,
        },
      };
    },
    summary(): StudySummary {
      const waiting = queue(() => true);
      const due = waiting.length;
      const next = due ? undefined : seen[0];
      const wait = next ? Date.parse(next.due) - now : Infinity;
      const near = next && new Date(Date.parse(next.due) + 15 * 60_000).toISOString();
      return {
        due,
        minutes: due ? Math.max(1, Math.round(due / 2)) : 0,
        fromBooks: [...new Set(waiting.map((c) => titles.get(c.deckId) ?? ''))],
        ...(next && wait <= 86_400_000
          ? {
              soon: {
                count: seen.filter((c) => c.due <= near!).length,
                bookTitle: titles.get(next.deckId) ?? '',
                inLabel: formatDurationLabel(wait),
              },
            }
          : {}),
      };
    },
    decks: (): DeckSummary[] => copy.decks.map(summaryOf).filter((d) => d.total),
    /** By its own id or its book's. Undefined when there is none here. */
    deck(id: string): DeckResponse | undefined {
      const deck = copy.decks.find((d) => d.id === id || d.bookId === id);
      if (!deck) return undefined;
      const order = (c: StudyCard) => (c.suspended ? 2 : 0) + (isNew(c) ? 0 : 1);
      const cards = [...cardsOf.get(deck.id)!].sort(
        (a, b) => order(a) - order(b) || compare(a.due, b.due),
      );
      return { deck: summaryOf(deck), cards: cards.map(plain) };
    },
  };
}
