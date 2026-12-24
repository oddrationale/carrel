import {
  ApiError,
  askWhoWillSee,
  changedSince,
  changeWhoSees,
  editionSharingDone,
  isLastShared,
  LAST_SHARED,
  nobodyElseSees,
  wasRefused,
  type AudienceNow,
  type BookDetail,
  type CarrelClient,
  type EditionSharing,
  type OneShared,
  type PreviewResponse,
} from '@carrel/client';

/** Something of this book is to be seen by others, and the person is asked first. */
export interface Asked {
  book: BookDetail;
  one: OneShared;
  what: 'share' | 'show';
  /** What the server says it would do. `null`: it's from before it could say. Not there while it's asked. */
  answer?: PreviewResponse | null;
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
  /**
   * Who sees it now. `sent`: the change is on its way, which only matters if the app ends before the answer. After
   * that it is what everything here says of it.
   */
  onAudience: (book: BookDetail, one: OneShared, now: AudienceNow, sent?: 'sent') => void;
  /** It is the only file others can open in the book, and `note` says what can be done instead. */
  onLastShared: (note: string) => void;
  say: (message: string) => void;
  /** Something was sent, and it's time to look at everything again. */
  onSettled: () => void;
}

export const STILL_BUSY = 'The last change is still on its way. Try again in a moment.';
export const NOT_KNOWN =
  'Your server didn’t answer, so it isn’t known whether this was done. Carrel asks again when there is a connection.';

const message = (e: unknown) =>
  e instanceof ApiError
    ? e.message
    : 'Your server didn’t answer. Check the connection, then try again.';

/**
 * Changes who sees one file of a book, or one summary or notes about it. Before others get to see something, the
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

  /** Does it, and has everything here say so. Fails when it wasn't done, or that isn't known. */
  const send = async (
    { client, onAudience, onSettled }: WhoSeesOptions,
    { book, one, answer }: Pick<Asked, 'book' | 'one' | 'answer'>,
    what: EditionSharing,
  ) => {
    sending = true;
    onAudience(book, one, 'unsure', 'sent');
    try {
      const now = await changeWhoSees(client, one, what, answer?.mark);
      onAudience(book, one, now);
      return now;
    } catch (e) {
      onAudience(book, one, wasRefused(e) ? 'asBefore' : 'unsure');
      throw e;
    } finally {
      sending = false;
      onSettled();
    }
  };

  const done = (
    { say }: WhoSeesOptions,
    { book, answer }: Pick<Asked, 'book' | 'answer'>,
    what: EditionSharing,
    now: { hiddenByOwner?: boolean | undefined },
  ) => {
    const effects = answer?.effects;
    // (As it is now: the book's owner may have hidden it since it was looked at.)
    say(
      editionSharingDone(
        what,
        now.hiddenByOwner ? (book.sharedBy?.name ?? 'the book’s owner') : undefined,
        effects?.operation === 'setEditionHidden' ? effects.seenBy : undefined,
      ),
    );
  };

  const look = async (o: WhoSeesOptions, q: Pick<Asked, 'book' | 'one' | 'what' | 'problem'>) => {
    const mine = ++turn;
    set(q);
    try {
      const answer = await askWhoWillSee(o.client, q.one, q.what);
      if (mine !== turn) return;
      if (!answer || !nobodyElseSees(answer)) return set({ ...q, answer });
      // Nobody else gets to see it by this. (The mark goes along all the same: the book may be shared by now.)
      await agree(o, { ...q, answer });
    } catch (e) {
      if (mine === turn) set({ ...q, problem: message(e) });
    }
  };

  const agree = async (o: WhoSeesOptions, q: Asked) => {
    const { problem: _, ...rest } = q;
    set({ ...rest, busy: true });
    try {
      const now = await send(o, q, q.what);
      close();
      done(o, q, q.what, now);
    } catch (e) {
      if (isLastShared(e)) {
        close();
        return o.onLastShared(LAST_SHARED);
      }
      // It's something else by now: asked again, as things are.
      if (changedSince(e))
        return void look(o, {
          book: q.book,
          one: q.one,
          what: q.what,
          problem: 'It changed while you were looking. Look again.',
        });
      // (What it would do now has to be asked anew, once it is known what it is now.)
      if (!wasRefused(e)) {
        close();
        return o.say(NOT_KNOWN);
      }
      set({ ...rest, problem: message(e) });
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
    async change(book: BookDetail, one: OneShared, what: EditionSharing) {
      const o = options();
      if (sending) return o.say(STILL_BUSY);
      if (what === 'share' || what === 'show') return look(o, { book, one, what });
      // (A question that is still open would be about how it was.)
      if (asked) close();
      try {
        done(o, { book }, what, await send(o, { book, one }, what));
      } catch (e) {
        if (isLastShared(e)) o.onLastShared(LAST_SHARED);
        else o.say(wasRefused(e) ? message(e) : NOT_KNOWN);
      }
    },
    /** They agree to what is asked. */
    async yes() {
      if (asked && asked.answer !== undefined && !asked.busy) await agree(options(), asked);
    },
    /** It couldn't be looked up. */
    async again() {
      if (!asked || asked.busy) return;
      const { book, one, what } = asked;
      await look(options(), { book, one, what });
    },
    /** Not while it is being done. */
    close: () => {
      if (asked && !asked.busy) close();
    },
  };
}
