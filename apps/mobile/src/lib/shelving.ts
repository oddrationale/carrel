import {
  ApiError,
  askWhatOthersWillSee,
  BOOKS_NOT_KNOWN,
  CHANGED_SINCE,
  changedSince,
  putOnShelf,
  sameAsSeen,
  shareBooks,
  whyNotShelved,
  type BookSummary,
  type CarrelClient,
  type HowSure,
  type SharingBook,
} from '@carrel/client';

import { plural } from './format';

export interface ShelvingOptions {
  client: Pick<
    CarrelClient,
    'previewChange' | 'serverLevel' | 'shareBooks' | 'addToShelf' | 'addManyToShelf' | 'books'
  >;
  /** Until the server is asked again after it, nobody can say who sees these books (`createHowSure`). */
  change: HowSure['change'];
  say: (message: string) => void;
  /** Something was sent, and it's time to look at everything again. */
  onSettled: () => void;
  /** These aren't in the library any more. */
  onGone: (ids: string[]) => void;
  /** They are on the shelf. */
  onDone: () => void;
  /** There is nothing left to do. */
  onClose: () => void;
}

interface Asked {
  /** One's own are looked at, to choose which to share. */
  review: boolean;
  /** What everyone would see of each. Not there while it's asked. `null`: the server is too old to say. */
  shown: ReadonlyMap<string, SharingBook> | null | undefined;
  /** It is being asked. (After something changed, what was shown stays meanwhile.) */
  looking: boolean;
  lookFailed?: string | undefined;
  /** Which are ticked, each with what was on screen then: a tick counts for that and nothing else. */
  ticked: ReadonlyMap<string, SharingBook>;
  /** Those whose tick came off by itself, until the person ticks them again. */
  tookOff: ReadonlySet<string>;
  /** Shared from here already, when the rest didn't work. */
  shared: ReadonlySet<string>;
  /** Shared from somewhere else, says the server. The lists, and what was chosen from them, can be older. */
  elsewhere: ReadonlySet<string>;
  /** Not in the library any more. */
  gone: ReadonlySet<string>;
  running: boolean;
  problem?: string | undefined;
}

export type Shelving = ReturnType<typeof createShelving>;

export const message = (e: unknown) =>
  e instanceof ApiError
    ? e.message
    : 'Your server didn’t answer. Check the connection, then try again.';

const lostLine = (n: number) =>
  `${n === 1 ? 'One book isn’t' : `${n} books aren’t`} in your library any more.`;

/**
 * Puts books on a shelf that aren't there yet. A shared shelf takes only shared books: of one's own that aren't,
 * nothing is shared unless it is ticked here, with what everyone will see of it on screen. What is sent carries the
 * server's mark of that, so nothing is shared that they weren't shown.
 */
export function createShelving(
  { shelf, books }: { shelf: { id: string; name: string; shared?: boolean }; books: BookSummary[] },
  options: () => ShelvingOptions,
) {
  let asked: Asked = {
    review: false,
    shown: undefined,
    looking: false,
    ticked: new Map(),
    tookOff: new Set(),
    shared: new Set(),
    elsewhere: new Set(),
    gone: new Set(),
    running: false,
  };
  /** Counts what was asked: an answer to an earlier question is for nobody. */
  let turn = 0;
  const listeners = new Set<() => void>();

  const viewOf = (a: Asked) => {
    const there = books.filter((b) => !a.gone.has(b.id));
    /** One's own that weren't shared by what is known here: the server is asked about them. */
    const unsure = shelf.shared ? there.filter((b) => !b.shared && !a.shared.has(b.id)) : [];
    /** One's own that nobody else sees. */
    const own = unsure.filter((b) => !a.elsewhere.has(b.id));
    /** Those that can go on the shelf as they are. */
    const ready = there.filter((b) => !own.includes(b));
    /** Those that can be ticked. */
    const can = own.filter((b) => a.shown?.get(b.id) && !a.shown.get(b.id)!.cannot);
    const chosen = can.filter((b) => a.ticked.has(b.id));
    return {
      ...a,
      unsure,
      own,
      ready,
      can,
      chosen,
      /** Some of those ticked have changed since, and aren't ticked any more. */
      unticked: own.some((b) => a.tookOff.has(b.id) && !a.ticked.has(b.id)),
      /** Shared from here, and not on the shelf yet: the shelf alone can be tried again. */
      again: !chosen.length && a.shared.size > 0 && ready.length > 0,
      shared: new Set([...a.shared].filter((id) => !a.gone.has(id) && !a.elsewhere.has(id))),
      elsewhere: new Set([...a.elsewhere].filter((id) => !a.gone.has(id))),
      lost: a.gone.size ? lostLine(a.gone.size) : '',
    };
  };
  let view = viewOf(asked);
  const set = (next: Partial<Asked>) => {
    asked = { ...asked, ...next };
    view = viewOf(asked);
    for (const listener of listeners) listener();
  };

  /** `keep`: what is on screen stays there until there is an answer. */
  const look = async (keep = false) => {
    const mine = ++turn;
    set({ looking: true, lookFailed: undefined, ...(keep ? {} : { shown: undefined }) });
    try {
      const shown = await askWhatOthersWillSee(
        options().client,
        view.unsure.map((b) => b.id),
      );
      if (mine !== turn) return;
      const elsewhere = new Set(asked.elsewhere);
      for (const [id, seen] of shown ?? [])
        if (seen.already) elsewhere.add(id);
        else elsewhere.delete(id);
      // When a book is different its tick comes off, and stays off, also if the book is changed back.
      const stale = [...asked.ticked.keys()].filter(
        (id) => shown?.has(id) && !sameAsSeen(shown.get(id)!, asked.ticked.get(id)),
      );
      set({
        shown,
        elsewhere,
        looking: false,
        ticked: new Map([...asked.ticked].filter(([id]) => !stale.includes(id))),
        tookOff: new Set([...asked.tookOff, ...stale]),
      });
    } catch (e) {
      if (mine === turn) set({ shown: undefined, looking: false, lookFailed: message(e) });
    }
  };

  const save = async (share: BookSummary[]) => {
    const { client, change, say, onSettled, onGone, onDone, onClose } = options();
    set({ running: true, problem: undefined });
    const lose = (gone: string[]) => {
      if (!gone.length) return;
      set({ gone: new Set([...asked.gone, ...gone]) });
      onGone(gone);
    };
    let ids = [...view.ready, ...share].map((b) => b.id);
    let lost = '';
    try {
      if (share.length) {
        const r = await shareBooks(
          client,
          share.map((b) => b.id),
          true,
          {
            shown: asked.shown,
            change,
            onLate: onSettled,
            onProgress: () => {},
            stopped: () => false,
          },
        );
        set({
          shared: new Set([...asked.shared, ...r.done]),
          elsewhere: new Set([...asked.elsewhere, ...r.already]),
        });
        // Those that aren't there any more are neither done nor left. They go on no shelf.
        const gone = share
          .map((b) => b.id)
          .filter((id) => !r.done.includes(id) && !r.left.includes(id));
        if (gone.length) lost = lostLine(gone.length);
        ids = ids.filter((id) => !gone.includes(id));
        lose(gone);
        if (changedSince(r.error)) {
          // Back at the list, which is read again.
          void look(true);
          return set({ problem: CHANGED_SINCE });
        }
        if (r.left.length)
          return set({
            problem: r.unknown
              ? `Nothing was added to the shelf. ${BOOKS_NOT_KNOWN}`
              : `${plural(r.left.length, 'book')} couldn’t be shared, so nothing was added to the shelf.${r.error === undefined ? '' : ` ${message(r.error)}`}`,
          });
      }
      if (!ids.length) {
        say(lost);
        return onClose();
      }
      await putOnShelf(client, shelf.id, ids);
      const shared = share.filter((b) => ids.includes(b.id) && !asked.elsewhere.has(b.id)).length;
      const also = shared ? ` Everyone here sees ${shared} more.` : '';
      say(`Added ${plural(ids.length, 'book')} to ${shelf.name}.${also}${lost && ` ${lost}`}`);
      onDone();
    } catch (e) {
      const { text, gone, notShared } = await whyNotShelved(client, e, ids, message);
      set({ problem: text });
      lose(gone);
      // One isn't shared any more, and it may be one that was shared a moment ago: all of those are looked at again.
      if (notShared && asked.shared.size + asked.elsewhere.size) {
        set({ shared: new Set(), elsewhere: new Set() });
        if (asked.review) void look(true);
      }
    } finally {
      set({ running: false });
      onSettled();
    }
  };

  return {
    get now() {
      return view;
    },
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    /** To what everyone would see of one's own. */
    async review() {
      if (asked.running) return;
      set({ review: true, problem: undefined });
      await look();
    },
    back() {
      if (asked.running) return;
      turn++;
      set({ review: false, looking: false, problem: undefined });
    },
    /** It couldn't be looked up. */
    lookAgain: () => look(),
    /**
     * `drawn`: the list that was on screen when they pressed. A tick is for that one: by the time it gets here there can
     * be another, and then it is for nothing.
     */
    tick(ids: readonly string[], drawn: Asked['shown']) {
      if (asked.running || asked.looking || !drawn || drawn !== asked.shown) return;
      const seen = ids.flatMap((id) => {
        const book = drawn.get(id);
        return book && !book.cannot ? [[id, book] as const] : [];
      });
      set({
        ticked: new Map([...asked.ticked, ...seen]),
        tookOff: new Set([...asked.tookOff].filter((id) => !seen.some(([x]) => x === id))),
        // (They have looked again.)
        problem: undefined,
      });
    },
    /** (Whatever is on screen by now: to share less is always right.) */
    untick(ids: readonly string[]) {
      if (asked.running) return;
      set({ ticked: new Map([...asked.ticked].filter(([id]) => !ids.includes(id))) });
    },
    /** Only those that can go on it as they are: nothing is shared. */
    async addReady() {
      if (!asked.running && view.ready.length) await save([]);
    },
    /** Shares those that are ticked, and adds them and the others. */
    async shareAndAdd() {
      if (asked.running || asked.looking || !view.chosen.length) return;
      await save(view.chosen);
    },
  };
}
