import {
  ApiError,
  isRefused,
  type AnswerStore,
  type Card,
  type CarrelClient,
  type Moment,
  type Rating,
  type ServerClock,
  type StudyCards,
} from '@carrel/client';
import { studyHere, type AnswerHere } from '@carrel/client/study-here';

import { oneAtATime } from './one-at-a-time';
import type { OwnDb } from './own-db';

export type StudyAsks = Pick<CarrelClient, 'studyCards' | 'review' | 'undoReview'>;
/** What this phone does in place of the server. */
type StudyClient = Pick<
  CarrelClient,
  'studySummary' | 'decks' | 'deck' | 'reviewNext' | 'review' | 'undoReview'
>;

interface Copy {
  cards: StudyCards;
  tag: string | null;
  /** When the server gave it, by its own clock. */
  heard: number;
}
interface Given {
  cardId: string;
  rating: Rating;
  durationMs: number;
  given: Moment;
}
interface Row {
  id: string;
  /** A `Given`. Of an Undo only the card counts. */
  body: string;
  /** Null: the server has it, but the copy is from before that. */
  waits: 'answer' | 'undo' | null;
}

/** The same answer once more changes nothing. An Undo of it does. */
const PUT = `insert into answers (id, body, waits) values (?, ?, ?)
  on conflict (id) do update set waits = 'undo' where excluded.waits = 'undo'`;

/** How long a review waits for what they did on other devices. */
const NEWS_MS = 2_000;

/**
 * Someone's flashcards: all of them, as the server last said, and each answer that it didn't have then. Everything
 * on screen follows from these two and the time. An answer goes only in the same write that brings a copy which has
 * it. No copy comes during a review, so what Undo needs is always here, and no card changes under someone's hands.
 */
export function createStudy({
  own,
  person,
  left,
  clock,
  isClosed,
  isAway,
}: {
  own: OwnDb;
  person: string;
  /** Where a review keeps the one answer that it isn't sure of. */
  left: AnswerStore;
  clock: ServerClock;
  isClosed: () => boolean;
  /** The server couldn't be reached just now. */
  isAway: () => boolean;
}) {
  /** Undefined: not looked yet. Null: there is none. */
  let copy: Copy | null | undefined;
  /** The answers that are in the copy already. (They are still there when the phone was too full to write.) */
  let counted = new Set<string>();
  /** The copy that counts couldn't be written. */
  let unwritten = false;
  /** What they changed in cards during a review. Null: deleted. */
  const edits = new Map<string, Card | null>();
  let client: StudyAsks | null = null;
  /** The reviews that are going on: one, or none. */
  let reviews = 0;
  let taken = false;
  const listeners = new Set<() => void>();

  const look = (): Copy | null => {
    if (copy !== undefined) return copy;
    try {
      const [row] = own.exists ? own.open().all<{ body: string }>('select body from cards') : [];
      return (copy = row ? (JSON.parse(row.body) as Copy) : null);
    } catch {
      return null; // Not now.
    }
  };
  const rows = (): Row[] =>
    own.exists ? own.open().all<Row>('select id, body, waits from answers order by rowid') : [];
  const tell = () => {
    for (const listener of listeners) listener();
  };
  /** What the server said, with every answer that it has by now. */
  const replace = (next: Copy | null) => {
    // (It counts also when it can't be written. Then the next start has the one before, with those answers.)
    counted = new Set(rows().flatMap((r) => (r.waits ? [] : [r.id])));
    copy = next;
    unwritten = true;
    edits.clear();
    tell();
    own.change((db) => {
      db.run('delete from answers where waits is null');
      db.run('delete from cards');
      if (next) db.run('insert into cards (body) values (?)', JSON.stringify(next));
    });
    unwritten = false;
  };

  /**
   * The answer that an older app left, or that was just being given when the app ended, becomes a row like all others.
   * Before anything is sent: once a copy has it, nobody could tell.
   */
  const take = async () => {
    if (taken) return;
    const it = await left.get();
    if (taken || isClosed()) return;
    const isTheirs = it?.userId === person;
    if (isTheirs) {
      const { reviewId, cardId, rating, durationMs, given, withdrawn } = it;
      const body: Given = { cardId, rating, durationMs, given };
      own.change((db) =>
        db.run(PUT, reviewId, JSON.stringify(body), withdrawn ? 'undo' : 'answer'),
      );
    }
    taken = true;
    if (isTheirs) await left.set(null);
  };
  const tryToTake = () => take().catch(() => {});
  void tryToTake();

  /** Everything that waits goes, one after the other. Then the server says how all cards are. */
  const { go, stop } = oneAtATime(async () => {
    const mine = client;
    const over = () => isClosed() || client !== mine;
    if (!mine || over()) return;
    await take();
    const waiting = rows().filter((r) => r.waits);
    // When an answer was given is said once and for all, so first hear what time it is there. (Any answer tells.)
    if (waiting.length && !clock.known)
      await mine.studyCards(look()?.tag ?? undefined).catch((error: unknown) => {
        if (!clock.known) throw error;
      });
    if (over()) return;
    for (const { id, body, waits } of waiting) {
      const { cardId, rating, durationMs, given } = JSON.parse(body) as Given;
      try {
        if (waits === 'undo') await mine.undoReview({ reviewId: id, cardId });
        else {
          const answeredAt = new Date(clock.timeOf(given)).toISOString();
          await mine.review(cardId, { id, rating, durationMs, answeredAt });
        }
      } catch (error) {
        // (Refused: the card is gone, and it is too in the next copy.)
        if (over() || !isRefused(error)) throw error;
      }
      if (over()) return;
      const sent =
        waits === 'undo'
          ? 'delete from answers where id = ?'
          : // (Unless they took it back meanwhile.)
            "update answers set waits = null where id = ? and waits = 'answer'";
      own.change((db) => db.run(sent, id));
    }
    // (An Undo that came meanwhile goes first. Else the copy would have the answer that they took back.)
    if (reviews || rows().some((r) => r.waits)) return;
    const asked = clock.now();
    try {
      const told = await mine.studyCards(look()?.tag ?? undefined);
      if (over() || reviews) return;
      if (told)
        replace({ cards: told.body, tag: told.tag, heard: Math.floor(clock.timeOf(asked)) });
      else if (unwritten || rows().some((r) => !r.waits)) replace(look());
    } catch (error) {
      const { status, code } = error as { status?: number; code?: string };
      if (over() || reviews || status !== 404 || code !== 'server_too_old') throw error;
      // It went back to a version that doesn't give them: what is here would never change any more.
      if (look()) replace(null);
    }
  }, isClosed);

  const now = () => {
    const { cards, heard } = look()!;
    const answers = rows().flatMap((r): AnswerHere[] => {
      if (r.waits === 'undo' || counted.has(r.id)) return [];
      const { cardId, rating, given } = JSON.parse(r.body) as Given;
      return [{ cardId, rating, at: Math.floor(clock.timeOf(given)) }];
    });
    const edited = cards.cards.flatMap((c) => {
      const e = edits.get(c.id);
      if (e === null) return [];
      return [e ? { ...c, question: e.question, answer: e.answer, suspended: e.suspended } : c];
    });
    return studyHere({ ...cards, cards: edited }, heard, answers, clock.now().at);
  };
  /** Kept at once, and sent when that can be done. */
  const keep = (sql: string, ...values: string[]) => {
    try {
      own.change((db) => db.run(sql, ...values));
    } catch {
      throw new ApiError(0, 'phone_full', 'Can’t save on this phone. Free up some space.');
    }
    void go();
  };

  return {
    /** Who to ask about flashcards: this phone from when it has them, and until then the server. */
    over: (online: StudyClient): StudyClient => ({
      studySummary: async () => (look() ? now().summary() : online.studySummary()),
      decks: async () => (look() ? { items: now().decks() } : online.decks()),
      // (A book without cards has no deck here.)
      deck: async (id) => (look() && now().deck(id)) || online.deck(id),
      reviewNext: async (deckId) => (look() ? now().next(deckId) : online.reviewNext(deckId)),
      async review(cardId, answer) {
        if (!look()) return online.review(cardId, answer);
        now().card(cardId);
        // (Kept as a moment: more can be known of the phone's clock by the time that it is sent.)
        const m = clock.now();
        const ago = Math.max(0, m.at - Date.parse(answer.answeredAt!));
        const given = { at: m.at - ago, own: m.own - ago, diff: m.diff };
        const { rating, durationMs } = answer;
        const body: Given = { cardId, rating, durationMs, given };
        keep(PUT, answer.id!, JSON.stringify(body), 'answer');
        const { item, remaining } = now().next(answer.deckId);
        return { next: item, remaining };
      },
      /** The server is told, also of one that it may never have had: the reply to that can have been lost. */
      async undoReview(undo) {
        if (!look()) return online.undoReview(undo);
        const { reviewId, cardId } = undo;
        keep(PUT, reviewId, JSON.stringify({ cardId }), 'undo');
        return { card: now().card(cardId) };
      },
    }),
    /** The next answer of the library lets them go (`sync`). */
    connect(next: StudyAsks | null) {
      client = next;
    },
    /** Resolves when everything was sent and the server has said what is new, or it can't be asked. */
    sync: go,
    /** For a review: from when it is `ready` until its `end` no copy comes. */
    begin() {
      let [begun, ended] = [false, false];
      const wait = () => new Promise<void>((done) => setTimeout(done, NEWS_MS));
      const news = client && !isAway() ? Promise.race([go(), wait()]) : tryToTake();
      return {
        /** It waits a little for what they did on other devices. */
        ready: news.then(() => {
          if (ended) return;
          begun = true;
          reviews++;
        }),
        end() {
          if (ended) return;
          ended = true;
          if (begun) reviews--;
          tell();
          void go();
        },
      };
    },
    /** They changed a card on the server during a review. Null: deleted. Undefined: it is as it was. */
    edited(id: string, card: Card | null | undefined) {
      if (card === undefined) edits.delete(id);
      else edits.set(id, card);
    },
    /** How many cards have an answer or Undo that the server doesn't have. Null: that can't be read now. */
    get unsent(): number | null {
      try {
        const waiting = rows().filter((r) => r.waits);
        return new Set(waiting.map((r) => (JSON.parse(r.body) as Given).cardId)).size;
      } catch {
        return null;
      }
    },
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    close: stop,
  };
}
