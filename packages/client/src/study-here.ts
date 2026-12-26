/**
 * Flashcards on a device: from the server's last word on all of them and the time follows what the lists of decks
 * need. The server does the same, and the test holds the two against each other.
 */
import {
  dayIn,
  formatDurationLabel,
  startOfDay,
  type Card,
  type DeckResponse,
  type DeckSummary,
  type StudyCards,
  type StudySummary,
} from '@carrel/shared';

type StudyCard = StudyCards['cards'][number];

const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const isNew = (c: StudyCard) => c.state === 'new';

function plain(card: StudyCard): Card {
  const { memory: _, ...rest } = card;
  return rest;
}

/** `heard`: when the server gave the copy. */
export function studyHere(copy: StudyCards, heard: number, now: number) {
  const at = new Date(now).toISOString();
  const midnight = startOfDay(copy.zone, dayIn(copy.zone, new Date(now)));
  // (On the day of the answer the server knows better: someone can have changed their time zone.)
  const start = midnight.getTime() > heard ? midnight.toISOString() : copy.dayStart;
  const firstToday = new Set(
    copy.today.filter((a) => a.first && a.at >= start).map((a) => a.cardId),
  );
  const allowance = Math.max(0, copy.newCardsPerDay - firstToday.size);
  const asked = copy.cards.filter((c) => !c.suspended);
  const seen = asked
    .filter((c) => !isNew(c))
    .sort((a, b) => compare(a.due, b.due) || compare(a.id, b.id));
  const titles = new Map(copy.decks.map((d) => [d.id, d.bookTitle]));

  const cardsOf = new Map(copy.decks.map((d) => [d.id, [] as StudyCard[]]));
  for (const c of copy.cards) cardsOf.get(c.deckId)?.push(c);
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

  return {
    summary(): StudySummary {
      const waiting = [
        ...seen.filter((c) => c.due <= at),
        ...asked.filter(isNew).slice(0, allowance),
      ];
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
