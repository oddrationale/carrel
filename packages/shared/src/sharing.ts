import { derivedKindLabel, editionName } from './format.js';
import type {
  BookDetail,
  BookSummary,
  DerivedItem,
  Edition,
  Shelf,
  ShelvesResponse,
} from './schemas.js';

/** What the apps say about sharing, the same in both, and sharing many books at once. */

type SharedBook = Pick<BookSummary, 'shared' | 'sharedBy'>;
type SharedEdition = Pick<Edition, 'addedBy' | 'yours' | 'shared' | 'hidden' | 'hiddenByOwner'>;

/** "Shared by Ishmael", in lists. Nothing for a private book. */
export const sharedLine = (book: SharedBook): string | undefined =>
  book.sharedBy ? `Shared by ${book.sharedBy.name}` : book.shared ? 'Shared by you' : undefined;

/** Whose a file on a shared book is, and who sees it. Nothing for what came with the book. */
export function editionSharedLine(book: SharedBook, edition: SharedEdition): string | undefined {
  const by = edition.addedBy && `Added by ${edition.addedBy.name}`;
  // (One's own that others don't see: never shown, or hidden since.)
  if (edition.hidden) return by ? `${by} · Hidden by you` : 'Only you';
  if (!edition.yours) return by;
  const who = !edition.shared
    ? 'Only you'
    : edition.hiddenByOwner
      ? `Hidden by ${book.sharedBy?.name ?? 'the book’s owner'}`
      : 'Everyone';
  return `Added by you · ${who}`;
}

/**
 * Who sees a file, or something made from a book, as the person looking is told: everyone on the server, only them,
 * or them and one other person. The server's rules are in its `services/access.ts`.
 */
export interface SeenBy {
  who: 'everyone' | 'you' | 'two';
  label: string;
}
const EVERYONE: SeenBy = { who: 'everyone', label: 'Everyone' };
/** Also of flashcards, which are never anyone else's to see. */
export const ONLY_YOU: SeenBy = { who: 'you', label: 'Only you' };
const youAnd = (other: { name: string }): SeenBy => ({
  who: 'two',
  label: `You and ${other.name}`,
});

export function editionSeenBy(book: SharedBook, edition: SharedEdition): SeenBy {
  if (!book.shared) return ONLY_YOU;
  if (edition.yours) {
    if (!edition.shared) return ONLY_YOU;
    // Hidden by the owner of the book, who still sees it.
    if (edition.hiddenByOwner) return book.sharedBy ? youAnd(book.sharedBy) : ONLY_YOU;
    return EVERYONE;
  }
  // Hidden by the person looking, on their own book: whoever added it still sees it.
  if (edition.hidden) return edition.addedBy ? youAnd(edition.addedBy) : ONLY_YOU;
  return EVERYONE;
}

/** Who sees the book itself. What is in it only says who sees it where that is someone else. */
export const bookSeenBy = (book: SharedBook): SeenBy => (book.shared ? EVERYONE : ONLY_YOU);

/** A summary or notes, the person's own or (with `by`) one that someone else shared */
type StudyItem = {
  kind: string;
  shared?: boolean | undefined;
  hiddenByOwner?: boolean | undefined;
  by?: { name: string } | undefined;
  hidden?: boolean | undefined;
};

export function derivedSeenBy(book: SharedBook, item: StudyItem): SeenBy {
  // Someone else's, which only the owner of the book still sees when they hide it.
  if (item.by) return item.hidden ? youAnd(item.by) : EVERYONE;
  if (!item.shared || (!book.shared && !book.sharedBy)) return ONLY_YOU;
  if (item.hiddenByOwner) return book.sharedBy ? youAnd(book.sharedBy) : ONLY_YOU;
  return EVERYONE;
}

/**
 * What someone can do about who reads a summary or notes: share or stop sharing their own, and on their own book hide
 * or show one that someone else shared. A transcript or read-along goes with its files instead.
 */
export function derivedSharing(book: SharedBook, item: StudyItem): EditionSharing | undefined {
  if (item.kind === 'read_along' || item.kind === 'transcript') return undefined;
  if (item.by) return book.sharedBy ? undefined : item.hidden ? 'show' : 'hide';
  if (item.shared) return 'keep';
  return book.shared || book.sharedBy ? 'share' : undefined;
}

/** How a file got onto a book, where that isn't with the book itself. Who sees it is `editionSeenBy`'s to say. */
export function editionAddedLine(book: SharedBook, edition: SharedEdition): string | undefined {
  const by = edition.addedBy && `Added by ${edition.addedBy.name}`;
  if (edition.hidden) return by && `${by} · Hidden by you`;
  if (!edition.yours) return by;
  return edition.hiddenByOwner
    ? `Added by you · Hidden by ${book.sharedBy?.name ?? 'the book’s owner'}`
    : 'Added by you';
}

export type EditionSharing = 'share' | 'keep' | 'hide' | 'show';
/**
 * What someone can do about who sees a file: share or keep their own on someone else's book, and hide or show any on a
 * book they share, their own or one that was added to it.
 */
export function editionSharing(
  book: SharedBook,
  edition: SharedEdition,
): EditionSharing | undefined {
  if (edition.yours) return edition.shared ? 'keep' : 'share';
  if (edition.hidden) return 'show';
  if (!book.sharedBy && (edition.addedBy || book.shared)) return 'hide';
  return undefined;
}
export const EDITION_SHARING: Record<EditionSharing, { label: string; done: string }> = {
  share: { label: 'Share with everyone', done: 'Shared with everyone.' },
  keep: { label: 'Stop sharing', done: 'Only you can see it now.' },
  hide: { label: 'Hide from others', done: 'Hidden from others.' },
  show: { label: 'Show to everyone', done: 'Everyone can see it now.' },
};

/**
 * What to say once one file's sharing is changed. `hiddenBy` is who the file that came back says hides it, which may
 * have happened since it was looked at.
 */
export function editionSharingDone(
  what: EditionSharing,
  hiddenBy?: string,
  /** Who sees the book */
  seenBy?: 'everyone' | 'you',
  several = false,
): string {
  if (what === 'share' && hiddenBy !== undefined)
    return `Shared with “${hiddenBy}” only. They hide it from others.`;
  if (what === 'show' && seenBy === 'you') return 'Others will see it when you share the book.';
  return several ? 'Everyone can see them now.' : EDITION_SHARING[what].done;
}

/** Why a book can't be shared: others would find nothing of its own to open in it. */
export const NOTHING_TO_SHARE = {
  no_files: 'This book has no files.',
  all_hidden: 'The files others can open are hidden. Show one first.',
  cannot_open: 'Carrel can’t open its files. Add an EPUB, PDF or audiobook first.',
} as const;

/** In a list, of a shared book: that some of the files added to it aren't shared yet. */
export const onlyYouLine = (files: number): string =>
  `${files} ${files === 1 ? 'file' : 'files'} only you see`;

/**
 * What stopping means, always in the same words: whether someone added something is theirs to know. (It is also what
 * happens when a shared book is deleted for good, or goes into a book that isn't shared.)
 */
export const OTHERS_KEEP = 'Others keep the files, notes and cards they added.';

/** Before a shared book goes to the trash. */
export const SHARED_IN_TRASH =
  'Others can’t see books in the trash. After permanent deletion, others keep the files, notes and cards they added.';

/**
 * That moving books into another changes who sees them, when it does. `share`: that what others couldn't see so far
 * is to be shared with them; without it, the files that move into a shared book are hidden from them there.
 */
export function movedSharing(
  from: (SharedBook & { title: string })[],
  into: SharedBook & { title: string },
  share = false,
): string | undefined {
  const changed = from.filter((b) => !!b.shared !== !!into.shared);
  if (!changed.length) return undefined;
  // Two books being merged often have one title: saying it twice would not tell them apart.
  const one = changed[0]!.title === into.title ? 'the other book' : `“${changed[0]!.title}”`;
  const it = changed.length === 1 ? one : `${changed.length} of these`;
  if (into.shared && !share)
    return `Everyone sees “${into.title}”. Only you will see the files from ${it}.`;
  return into.shared
    ? `Everyone sees “${into.title}”, so everyone will see ${it} too.`
    : `Only you see “${into.title}”, so ${it} will no longer be shared or on a shared shelf. ${OTHERS_KEEP}`;
}

/** What a book can be to the one it is merged into. */
export const MERGE_AS = [
  { as: 'companion', label: 'A workbook or guide', hint: 'Shown under Study.' },
  { as: 'full', label: 'The same book', hint: 'Opens with Read or Listen.' },
] as const;
export type MergeAs = (typeof MERGE_AS)[number]['as'];

/** What to say before two books are merged: of the one that stays, of the one that goes into it, and of both. */
export const mergeWords = (
  from: SharedBook & { title: string },
  into: SharedBook & { title: string },
  as: MergeAs,
  share = false,
) => ({
  into: 'Keeps its title and cover.',
  // (A workbook's shelves aren't the book's.)
  from: `Its files, places, cards${as === 'full' ? ', notes and shelves' : ' and notes'} move to the first book.`,
  text: [movedSharing([from], into, share), 'This can’t be undone.'].filter((t) => !!t),
});

/** The files that a merge brought into a shared book, and that others don't see yet. (Not those hidden on purpose.) */
export const keptPrivate = (
  from: Pick<BookDetail, 'editions'>,
  now: SharedBook & Pick<BookDetail, 'editions'>,
): Edition[] =>
  now.shared
    ? now.editions.filter(
        (e) =>
          editionSharing(now, e) === 'show' &&
          from.editions.some((was) => was.id === e.id && !was.hidden),
      )
    : [];

const quotedList = (editions: Edition[]) =>
  editions.map((e) => `“${editionName(e)}”`).join(' and ');

/**
 * The person's summaries and notes that others read now and won't once this file is a book of its own: what was made
 * only from it goes with it. (Their own items name every file they were made from.)
 */
export function notesOthersLose(
  book: SharedBook & Pick<BookDetail, 'derived'>,
  edition: Pick<Edition, 'id'>,
): DerivedItem[] {
  if (!book.shared && !book.sharedBy) return [];
  return (book.derived ?? []).filter(
    (i) =>
      i.shared &&
      ((i.sources.length === 1 && i.sources[0] === edition.id) ||
        i.scope.editionId?.toLowerCase() === edition.id),
  );
}

/** That others no longer read them, naming each. `name` puts a title or a person's name in quotes. */
export function notesLostLine(
  book: SharedBook,
  lost: DerivedItem[],
  name: (text: string) => string = (text) => `“${text}”`,
): string | undefined {
  if (!lost.length) return undefined;
  const names = lost.map((i) => `your ${derivedKindLabel(i.kind).toLowerCase()} ${name(i.title)}`);
  const all =
    names.length === 1 ? names[0] : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
  // What the book's owner hid, only they read.
  const who =
    book.sharedBy && lost.every((i) => i.hiddenByOwner)
      ? `${name(book.sharedBy.name)} loses`
      : 'Others lose';
  return `${who} ${all}, made from this file. What people downloaded stays with them.`;
}

/** What “Move to new book” does and what is lost by it, before it does (#172). One paragraph each. */
export function separateWords(
  book: SharedBook & Pick<BookDetail, 'title' | 'editions' | 'readAlongs' | 'derived'>,
  edition: Edition,
) {
  const others = (ids: (string | undefined)[]) =>
    book.editions.filter((e) => e.id !== edition.id && ids.includes(e.id));
  const synced = others(
    (book.readAlongs ?? [])
      .filter((r) => r.audioEditionId === edition.id || r.ebookEditionId === edition.id)
      .flatMap((r) => [r.audioEditionId, r.ebookEditionId]),
  );
  const seen = editionSeenBy(book, edition);
  const who =
    seen.who === 'everyone'
      ? 'Everyone else'
      : seen.who === 'two'
        ? (edition.addedBy ?? book.sharedBy)?.name
        : undefined;
  return {
    title: `Move “${editionName(edition)}” to a new book?`,
    text: [
      `It leaves “${book.title}” and becomes a separate book${who ? ' that only you see' : ''}. You keep your place.`,
      synced.length > 0 && `Its read-along with ${quotedList(synced)} is permanently deleted.`,
      who &&
        `${who} loses it, their place in it and any read-along they made with it. What people downloaded stays with them.`,
      notesLostLine(book, notesOthersLose(book, edition)),
    ].filter((line) => typeof line === 'string'),
    button: 'Move',
  };
}

/**
 * What to say before sharing books, or before stopping. One paragraph each. `shelf`: they are shared to go on this one.
 */
export function sharingWords(books: { title: string }[], share: boolean, shelf?: string) {
  const one = books.length === 1;
  const it = one ? 'it' : 'them';
  const what = one ? `“${books[0]!.title}”` : `${books.length} books`;
  return share
    ? {
        title: `Share ${what}?`,
        text: shelf
          ? [
              `Only shared books can go on “${shelf}”. Everyone on this server will be able to read, listen to and download ${it}, until you stop sharing.`,
            ]
          : [
              `Everyone on this server will be able to read, listen to and download ${it}.`,
              // (Notes shared one by one before stay shared, and a screen that lists them says which.)
              `Your ${one ? 'place' : 'places'}, cards and unshared notes stay private.`,
              'You can stop sharing at any time.',
            ],
        button: shelf ? 'Share and add' : 'Share',
        doing: 'Sharing',
        done: `Shared ${what}.`,
      }
    : {
        title: `Stop sharing ${what}?`,
        text: [
          `Only you will see ${it}. ${one ? 'It leaves' : 'They leave'} shared shelves.`,
          `${OTHERS_KEEP} Those don’t come back if you share ${it} again.`,
        ],
        button: 'Stop sharing',
        doing: 'Stopping',
        done: `Stopped sharing ${what}.`,
      };
}

/** The two libraries a shelf can be in, for whoever makes one. */
export const SHELF_LIBRARIES = {
  /** (`label` is what the Android app still says; `name` is what the library is called.) */
  mine: { label: 'Mine', name: 'My library', hint: 'Only you can see it.' },
  shared: {
    label: 'Shared',
    name: 'Shared library',
    hint: 'Everyone can see it and add shared books.',
  },
} as const;
export type ShelfLibrary = keyof typeof SHELF_LIBRARIES;

/** Under a shared shelf's name. Nothing for one's own. */
export const shelfSharedLine = (shelf: Pick<Shelf, 'shared' | 'madeBy'>): string | undefined =>
  shelf.shared
    ? ['Shared', shelf.madeBy && `Made by ${shelf.madeBy.name}`].filter(Boolean).join(' · ')
    : undefined;

export interface ShelfGroup {
  whose: ShelfLibrary;
  /** With only one kind, "Shelves" says enough. */
  title: string;
  shelves: Shelf[];
}
/** Shelves to list: both kinds, told apart, or only one. A kind without any is left out unless it was asked for. */
export function shelfGroups(all: ShelvesResponse, whose?: ShelfLibrary): ShelfGroup[] {
  const own = { whose: 'mine' as const, title: 'My shelves', shelves: all.items };
  const shared = { whose: 'shared' as const, title: 'Shared shelves', shelves: all.shared ?? [] };
  if (whose) return [whose === 'mine' ? own : shared];
  return shared.shelves.length
    ? [own, shared].filter((g) => g.shelves.length)
    : [{ ...own, title: 'Shelves' }];
}

/** Every shelf the person sees, their own first. */
export const allShelves = (all: ShelvesResponse | undefined): Shelf[] =>
  all ? [...all.items, ...(all.shared ?? [])] : [];

/** The shelves these books can go on: a shared one takes only shared books. */
export const shelvesFor = (
  all: ShelvesResponse | undefined,
  books: Pick<BookSummary, 'shared'>[],
): Shelf[] => allShelves(all).filter((s) => !s.shared || books.every((b) => b.shared));

/** What deleting a shelf means, before it happens. */
export const deleteShelfText = (shelf: Pick<Shelf, 'shared'>): string =>
  shelf.shared
    ? 'Everyone loses this shelf. The books stay in the library.'
    : 'The books stay in your library.';

/** So many go in one request: few enough to say how far it is, and to stop in between. */
export const SHARE_AT_ONCE = 100;
/** A request takes about a second. After this long the connection is gone, and nobody should have to wait for it. */
const GIVE_UP_MS = 30_000;

// Browsers, Node and React Native all have these; this package has no types of any of them.
declare function setTimeout(run: () => void, ms: number): unknown;
declare function clearTimeout(timer: unknown): void;

function inTime<T>(answer: Promise<T>, ms: number): Promise<T> {
  let timer: unknown;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error('Can’t reach the server. Check your connection and try again.')),
      ms,
    );
  });
  return Promise.race([answer, late]).finally(() => clearTimeout(timer));
}

export interface ManyShared {
  done: string[];
  /** As they were, or not known: doing them again is fine. */
  left: string[];
  /** What it stopped on */
  error?: unknown;
}

/**
 * Share many books, or stop sharing them, a hundred at a time. It ends early when `stopped` says so or when the
 * server can't be reached or doesn't answer. Books that aren't there any more (`isGone`) don't hold up the others and aren't counted.
 */
export async function shareMany(
  bookIds: string[],
  {
    send,
    isGone,
    onProgress,
    stopped = () => false,
    giveUpAfter = GIVE_UP_MS,
  }: {
    /**
     * `givenUp` says that these were reported as left, because no answer came in time: from then on nothing of theirs
     * may be written any more.
     */
    send: (bookIds: string[], givenUp: () => boolean) => Promise<{ failed: string[] }>;
    isGone: (error: unknown) => boolean;
    onProgress?: (done: number) => void;
    stopped?: () => boolean;
    /** Milliseconds, for one request */
    giveUpAfter?: number;
  },
): Promise<ManyShared> {
  const done: string[] = [];
  const left: string[] = [];
  const queue: string[][] = [];
  for (let i = 0; i < bookIds.length; i += SHARE_AT_ONCE)
    queue.push(bookIds.slice(i, i + SHARE_AT_ONCE));
  let error: unknown;
  while (queue.length && !stopped()) {
    const ids = queue[0]!;
    let late = false;
    try {
      const failed = new Set(
        (
          await inTime(
            send(ids, () => late),
            giveUpAfter,
          )
        ).failed,
      );
      for (const id of ids) (failed.has(id) ? left : done).push(id);
      queue.shift();
    } catch (e) {
      late = true;
      if (!isGone(e)) {
        error = e;
        break;
      }
      // One of them is gone, and then nothing happened to any. One by one says which.
      queue.splice(0, 1, ...(ids.length > 1 ? ids.map((id) => [id]) : []));
    }
    onProgress?.(done.length + left.length);
  }
  return { done, left: [...left, ...queue.flat()], ...(error === undefined ? {} : { error }) };
}
