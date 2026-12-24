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

/** Of a file of one's own on a shared book that others don't see: never shown, or hidden since. */
const ONLY_YOU_SEE_IT = 'Only you see it';

/** Whose a file on a shared book is, and who sees it. Nothing for what came with the book. */
export function editionSharedLine(book: SharedBook, edition: SharedEdition): string | undefined {
  const by = edition.addedBy && `Added by ${edition.addedBy.name}`;
  if (edition.hidden) return by ? `${by} · You hid this from others` : ONLY_YOU_SEE_IT;
  if (!edition.yours) return by;
  const who = !edition.shared
    ? 'Only you see it'
    : edition.hiddenByOwner
      ? `Hidden from others by ${book.sharedBy?.name ?? 'the book’s owner'}`
      : 'Everyone here sees it';
  return `You added this · ${who}`;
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
/** Also of flashcards and highlights, which are never anyone else's to see. */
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
  if (edition.hidden) return by ? `${by} · You hid this from others` : ONLY_YOU_SEE_IT;
  if (!edition.yours) return by;
  return edition.hiddenByOwner
    ? `You added this · Hidden from others by ${book.sharedBy?.name ?? 'the book’s owner'}`
    : 'You added this';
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
  share: { label: 'Share with everyone here', done: 'Everyone here sees it now.' },
  keep: { label: 'Stop sharing', done: 'Only you see it now.' },
  hide: { label: 'Hide from everyone else', done: 'Hidden from everyone else.' },
  show: { label: 'Show to everyone here', done: 'Everyone here sees it now.' },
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
): string {
  if (what === 'share' && hiddenBy !== undefined)
    return `“${hiddenBy}” sees it now. Nobody else does until they show it.`;
  if (what === 'show' && seenBy === 'you')
    return 'It isn’t hidden any more. Others see it once you share the book.';
  return EDITION_SHARING[what].done;
}

/** Why a book can't be shared: others would find nothing of its own to open in it. */
export const NOTHING_TO_SHARE = {
  no_files: 'There are no files in this book, so others would find nothing in it.',
  all_hidden:
    'No file of this book that Carrel can open is shown to others, so they would find nothing to open in it. Show one first.',
  cannot_open:
    'Carrel can’t open any file of this book, so others would find nothing in it. Add an EPUB, PDF or audiobook first.',
} as const;

/** In a list, of a shared book: that some of the files added to it aren't shared yet. */
export const onlyYouLine = (files: number): string =>
  files === 1 ? '1 file: only you see it' : `${files} files: only you see them`;

/**
 * What stopping means, always in the same words: whether someone added something is theirs to know. (It is also what
 * happens when a shared book is deleted for good, or goes into a book that isn't shared.)
 */
export const othersKeep = (books: number): string =>
  `What other people added to ${books === 1 ? 'it' : 'them'}, such as files, notes and cards, stays theirs, in ${books === 1 ? 'a book' : 'books'} of their own.`;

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
  const one = changed[0]!.title === into.title ? 'the other one' : `“${changed[0]!.title}”`;
  const it = changed.length === 1 ? one : `${changed.length} of these`;
  if (into.shared && !share)
    return `Everyone here sees “${into.title}”. Only you will see what comes from ${it}.`;
  return into.shared
    ? `Everyone here sees “${into.title}”, so they will see ${it} too.`
    : `Only you see “${into.title}”, so ${it} won’t be shared any more. ${othersKeep(changed.length)}`;
}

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
      ? `${name(book.sharedBy.name)} no longer reads`
      : 'Others here no longer read';
  return `${who} ${all}: made from this file, ${lost.length === 1 ? 'it goes' : 'they go'} with it. What people downloaded by then stays with them.`;
}

/** What “Make it its own book” does and what is lost by it, before it does (#172). One paragraph each. */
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
  const [madeFrom] = others([edition.sourceEditionId]);
  const madeOfIt = book.editions.filter((e) => e.sourceEditionId === edition.id);
  const seen = editionSeenBy(book, edition);
  const who =
    seen.who === 'everyone'
      ? 'Everyone else here'
      : seen.who === 'two'
        ? (edition.addedBy ?? book.sharedBy)?.name
        : undefined;
  return {
    title: `Make “${editionName(edition)}” its own book?`,
    text: [
      `It leaves “${book.title}” and shows in your library by itself${who ? ', where only you see it' : ''}. Your place in it is kept.`,
      synced.length > 0 &&
        `Its read-along with ${quotedList(synced)} is deleted. Moving it back doesn’t bring that back: it has to be made again.`,
      madeFrom && `That it was made from “${editionName(madeFrom)}” is forgotten.`,
      madeOfIt.length > 0 && `That ${quotedList(madeOfIt)} was made from it is forgotten.`,
      who &&
        `${who} sees it now, and loses it with their place in it. If someone synced it with a file of their own, that read-along is deleted too. What people downloaded by then stays with them.`,
      notesLostLine(book, notesOthersLose(book, edition)),
    ].filter((line) => typeof line === 'string'),
    button: 'Make it its own book',
  };
}

/** What to say before sharing books, or before stopping. One paragraph each. */
export function sharingWords(books: { title: string }[], share: boolean) {
  const one = books.length === 1;
  const it = one ? 'it' : 'them';
  const what = one ? `“${books[0]!.title}”` : `${books.length} books`;
  return share
    ? {
        title: `Share ${what}?`,
        text: [
          `Everyone on this server will see ${it} and can read, listen to and download ${it}.`,
          // (Notes shared one by one before stay shared, and a screen that lists them says which.)
          `Your highlights, cards, reading ${one ? 'place' : 'places'} and any notes you haven’t shared stay private.`,
          'You can stop sharing at any time.',
        ],
        button: 'Share',
        doing: 'Sharing',
        done: one ? `Everyone here sees ${what} now.` : `Everyone here sees these ${what} now.`,
      }
    : {
        title: `Stop sharing ${what}?`,
        text: [
          `Only you will see ${it}, and ${one ? 'it leaves any shared shelf it is on' : 'they leave the shared shelves they are on'}.`,
          `${othersKeep(books.length)} Sharing again doesn’t bring that back.`,
        ],
        button: 'Stop sharing',
        doing: 'Stopping',
        done: one ? `Only you see ${what} now.` : `Only you see these ${what} now.`,
      };
}

/** The two libraries a shelf can be in, for whoever makes one. */
export const SHELF_LIBRARIES = {
  /** (`label` is what the Android app still says; `name` is what the library is called.) */
  mine: { label: 'Mine', name: 'My library', hint: 'Only you see it.' },
  shared: {
    label: 'Shared',
    name: 'Shared library',
    hint: 'Everyone here sees it and can put shared books on it.',
  },
} as const;
export type ShelfLibrary = keyof typeof SHELF_LIBRARIES;

/** Under a shared shelf's name. Nothing for one's own. */
export const shelfSharedLine = (shelf: Pick<Shelf, 'shared' | 'madeBy'>): string | undefined =>
  shelf.shared
    ? ['Everyone here sees it', shelf.madeBy && `Made by ${shelf.madeBy.name}`]
        .filter(Boolean)
        .join(' · ')
    : undefined;

export interface ShelfGroup {
  whose: ShelfLibrary;
  /** With only one kind, "Shelves" says enough. */
  title: string;
  shelves: Shelf[];
}
/** Shelves to list: both kinds, told apart, or only one. A kind without any is left out unless it was asked for. */
export function shelfGroups(all: ShelvesResponse, whose?: ShelfLibrary): ShelfGroup[] {
  const own = { whose: 'mine' as const, title: 'Your shelves', shelves: all.items };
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
    ? 'It goes for everyone here. The books on it stay in the library.'
    : 'The books on it stay in your library.';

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
      () => reject(new Error('Your server didn’t answer. Check the connection, then try again.')),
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
