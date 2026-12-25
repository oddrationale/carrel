import {
  editionSharingDone,
  effectWords,
  fileLines,
  showFilesWords,
  type BookDetail,
  type EditionSharing,
  type EffectWords,
  type PreviewResponse,
  type SetEditionHiddenEffects,
} from '@carrel/shared';
import { NOT_KNOWN, type HowSure } from './heard.js';
import { ApiError, type CarrelClient } from './index.js';
import {
  askWhoWillSee,
  ChangedSince,
  changedSince,
  changeWhoSees,
  isLastShared,
  LAST_SHARED,
  LOOK_AGAIN,
  nobodyElseSees,
  sameShown,
  wasRefused,
  type OneShared,
} from './share-preview.js';

/** The book it is about, as far as that matters here */
type Book = Pick<BookDetail, 'id' | 'sharedBy' | 'editions'>;

/** Something of this book is to be seen by others, and the person is asked first. */
export interface Asked {
  book: Book;
  /** Several only when they are files to show. */
  ones: OneShared[];
  what: 'share' | 'show';
  /** What the server says each would do. `null`: it's from before it could say. Not there while it's asked. */
  answers?: (PreviewResponse | null)[];
  /** It is being done. */
  busy?: boolean;
  problem?: string;
}

export interface WhoSeesOptions {
  /** The server, by whoever is signed in when something is changed. */
  client: Pick<
    CarrelClient,
    | 'previewChange'
    | 'serverLevel'
    | 'shareEdition'
    | 'hideEdition'
    | 'shareDerived'
    | 'hideDerived'
  >;
  /** Until the server is asked again after it, nobody can say who sees the book (`createHowSure`). */
  change: HowSure['change'];
  say: (message: string) => void;
  /** Something was sent, and it's time to look at everything again. */
  onSettled: () => void;
}

export const STILL_BUSY = 'Your last change is still being saved. Try again.';

const message = (e: unknown) =>
  e instanceof ApiError
    ? e.message
    : 'Can’t reach the server. Check your connection and try again.';

const showsFile = (a: PreviewResponse | null): SetEditionHiddenEffects[] =>
  a?.effects.operation === 'setEditionHidden' ? [a.effects] : [];

/** What to ask. `undefined` while the server is asked, `null` when it's one that can't say. */
export function askedWords({
  book,
  ones,
  answers,
}: Asked): Pick<EffectWords, 'title' | 'paragraphs' | 'yes'> | null | undefined {
  if (!answers) return undefined;
  const [first] = answers;
  if (answers.length === 1) return first ? effectWords(first.effects) : null;
  const lines = fileLines(book.editions).filter((_, i) =>
    ones.some((one) => one.id === book.editions[i]!.id),
  );
  return showFilesWords(answers.flatMap(showsFile), lines);
}

/**
 * Changes who sees files of a book, or one summary or notes about it. Before others get to see something, the
 * server says what that is and the person agrees; what is done carries that answer's mark, so nothing is shared that
 * they weren't told of. One change at a time: so an answer is always about the question that is open.
 */
export function createWhoSees(options: () => WhoSeesOptions) {
  let asked: Asked | null = null;
  /** Counts what was asked: an answer to a question that was closed, or asked again, is for nobody. */
  let turn = 0;
  let sending = false;
  const listeners = new Set<() => void>();
  const set = (next: Asked | null) => {
    asked = next;
    for (const listener of listeners) listener();
  };
  const close = () => {
    turn += 1;
    set(null);
  };

  /** Fails when it wasn't done, or that isn't known. */
  const send = async <T>(
    { change, onSettled }: WhoSeesOptions,
    book: Book,
    run: () => Promise<T>,
  ) => {
    sending = true;
    try {
      return await change([book.id], run);
    } finally {
      sending = false;
      onSettled();
    }
  };

  const done = (
    { say }: WhoSeesOptions,
    book: Book,
    what: EditionSharing,
    now: { hiddenByOwner?: boolean | undefined } | undefined,
    answers: Asked['answers'] = [],
  ) =>
    // (As it is now: the book's owner may have hidden it since it was looked at.)
    say(
      editionSharingDone(
        what,
        now?.hiddenByOwner ? (book.sharedBy?.name ?? 'the book’s owner') : undefined,
        answers.flatMap(showsFile)[0]?.seenBy,
        answers.length > 1,
      ),
    );

  const look = async (o: WhoSeesOptions, q: Omit<Asked, 'answers' | 'busy'>) => {
    const mine = ++turn;
    set(q);
    try {
      const answers = await Promise.all(q.ones.map((one) => askWhoWillSee(o.client, one, q.what)));
      if (mine !== turn) return;
      if (!answers.every((a) => a && nobodyElseSees(a))) return set({ ...q, answers });
      // Nobody else gets to see it by this. (The mark goes along all the same: the book may be shared by now.)
      await agree(o, { ...q, answers });
    } catch (e) {
      if (mine === turn) set({ ...q, problem: message(e) });
    }
  };

  const agree = async (o: WhoSeesOptions, q: Asked) => {
    const mine = ++turn;
    const { book, ones, what, answers = [] } = q;
    set({ book, ones, what, answers, busy: true });
    let shown = 0;
    let sent = false;
    try {
      const now = await send(o, book, async () => {
        let last;
        for (const [i, one] of ones.entries()) {
          // (Showing a file changes the book, and with it the mark of the next.)
          const answer = i ? await askWhoWillSee(o.client, one, what) : answers[0];
          if (i && !sameShown(answer, answers[i])) throw new ChangedSince(LOOK_AGAIN);
          sent = true;
          last = await changeWhoSees(o.client, one, what, answer?.mark);
          sent = false;
          shown++;
        }
        return last;
      });
      if (mine === turn) close();
      done(o, book, what, now, answers);
    } catch (e) {
      const unknown = sent && !wasRefused(e);
      const problem =
        (shown ? `Everyone can see ${shown} of the ${ones.length} files now. ` : '') +
        (unknown ? NOT_KNOWN : changedSince(e) ? LOOK_AGAIN : message(e));
      // They are on another page by now, or it has to be known first how it is now: there is nothing more to ask.
      if (unknown || mine !== turn) {
        if (mine === turn) close();
        return o.say(problem);
      }
      // What is done isn't asked again. If it's something else by now, the rest is asked again, as things are.
      const left = { book, ones: ones.slice(shown), what, problem };
      if (changedSince(e)) return void look(o, left);
      set({ ...left, answers: answers.slice(shown) });
    }
  };

  return {
    get asked() {
      return asked;
    },
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    /** `onLastShared`: it is the only file others can open in the book, and `note` says what can be done instead. */
    change: async (
      book: Book,
      ones: OneShared[],
      what: EditionSharing,
      onLastShared?: (note: string) => void,
    ) => {
      const o = options();
      if (sending) return o.say(STILL_BUSY);
      if (what === 'share' || what === 'show') return look(o, { book, ones, what });
      // (A question that is still open would be about how it was.)
      if (asked) close();
      try {
        done(o, book, what, await send(o, book, () => changeWhoSees(o.client, ones[0]!, what)));
      } catch (e) {
        if (isLastShared(e)) (onLastShared ?? o.say)(LAST_SHARED);
        else o.say(wasRefused(e) ? message(e) : NOT_KNOWN);
      }
    },
    /** They agree to what is asked. */
    async yes() {
      if (asked && asked.answers && !asked.busy) await agree(options(), asked);
    },
    /** It couldn't be looked up. */
    async again() {
      if (!asked || asked.busy) return;
      const { book, ones, what } = asked;
      await look(options(), { book, ones, what });
    },
    /** They are on another page: what they agreed to goes on, and nothing more is asked about it. */
    leave: close,
    /** Not while it is being done. */
    close: () => {
      if (asked && !asked.busy) close();
    },
  };
}
