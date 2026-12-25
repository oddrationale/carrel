import {
  canChangeEdition,
  editionName,
  editionProvenance,
  extentLabel,
  fileSize,
  hoursMinutes,
  isAiMade,
  pct,
  splitEditions,
} from './format.js';
import type { BookDetail, Edition } from './schemas.js';
import { editionAddedLine } from './sharing.js';

/** A book's files, the same in both apps: which one opens, how they are listed, and where each can go. */

/** The ebooks that Carrel can open. */
export const readable = (e: Edition): boolean =>
  e.kind === 'ebook' && (e.format === 'epub' || e.format === 'pdf');

/** Other files are only stored. */
export const openable = (e: Edition): boolean =>
  e.kind === 'audiobook' ? e.files.length > 0 : readable(e);

/** What Read opens: the one the server says opens (the reader's pick), else the first EPUB, else the first PDF. */
export function readEdition(
  book: Pick<BookDetail, 'editions'> & Partial<Pick<BookDetail, 'preferred'>>,
): Edition | undefined {
  const all = splitEditions(book.editions).book.filter(readable);
  return (
    all.find((e) => e.id === book.preferred?.ebook) ??
    all.find((e) => e.format === 'epub') ??
    all[0]
  );
}

const KIND = { ebook: 'Ebook', audiobook: 'Audiobook' } as const;

/** Under which headings the files are listed. Those that Read and Listen choose from come first. */
export function fileGroups(editions: Edition[]) {
  const { book, companions } = splitEditions(editions);
  return [
    { title: KIND.ebook, files: book.filter((e) => e.kind === 'ebook') },
    { title: KIND.audiobook, files: book.filter((e) => e.kind === 'audiobook') },
    { title: 'Study', files: companions },
  ]
    .filter((g) => g.files.length)
    .map((g) => ({
      ...g,
      /** With two or more that open, one is chosen. */
      choice: g.title !== 'Study' && g.files.filter(openable).length > 1,
    }));
}
export const CHOOSE_FILE = 'Choose which file Read or Listen opens.';

/** The file's name in the app, with the name it was uploaded with when two would be called the same. */
export function fileLabel(e: Edition, all: Edition[]): string {
  const name = editionName(e);
  const twin = all.some((o) => o.id !== e.id && o.kind === e.kind && editionName(o) === name);
  return twin && e.files[0] ? `${name} · ${e.files[0].name}` : name;
}

const line = (...parts: (string | false | undefined)[]) => parts.filter(Boolean).join(' · ');
const sizeOf = (e: Edition) => (e.durationMs ? hoursMinutes(e.durationMs) : fileSize(e.sizeBytes));

/**
 * Under a file's name in the list of files. That someone hid it is only said when it is `sure` how it is now. (Who
 * sees it stands under that.)
 */
export const fileLine = (book: BookDetail, e: Edition, sure: boolean): string =>
  line(
    extentLabel(e),
    editionAddedLine(book, sure ? e : { ...e, hidden: undefined, hiddenByOwner: undefined }),
    editionProvenance(book, e),
    sizeOf(e),
    !openable(e) && 'Can’t be opened in Carrel',
  );

/** Under its name on the page, for a workbook, excerpt or podcast. */
export const studyLine = (e: Edition): string =>
  line(
    extentLabel(e),
    e.kind === 'audiobook' ? 'Audio' : editionName({ ...e, extent: 'full' }),
    isAiMade(e.provenance) && 'AI-made',
    e.progress ? `${pct(e.progress.fraction)}%` : sizeOf(e),
  );

const count = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

/** All else there is to say of one file, where its actions are. */
export const fileDetails = (book: BookDetail, e: Edition, sure: boolean): string =>
  line(
    fileLine(book, e, sure),
    e.files.length > 1 ? count(e.files.length, 'file') : e.files[0]?.name,
    !!e.durationMs && fileSize(e.sizeBytes),
    !!e.pageCount && count(e.pageCount, 'page'),
  );

export interface FileMove {
  to: 'study' | 'book' | 'new';
  label: string;
  hint: string;
}
/** Where one of the files can go, for whoever may change it. */
export function fileMoves(book: BookDetail, e: Edition): FileMove[] {
  if (!canChangeEdition(book, e) || book.editions.length < 2) return [];
  const { book: own, companions } = splitEditions(book.editions);
  const moves: FileMove[] = [];
  if (companions.some((c) => c.id === e.id))
    moves.push({ to: 'book', label: KIND[e.kind], hint: 'It’s the book itself.' });
  else if (own.length > 1)
    moves.push({ to: 'study', label: 'Study', hint: 'It’s a workbook or guide.' });
  moves.push({ to: 'new', label: 'New book', hint: 'It’s a different book.' });
  return moves;
}

/**
 * The older audio that a newer version of the audiobook replaced, and deleting it. Nothing when there is none.
 * (`title` and `text` are for a server that can't say itself what goes.)
 */
/** What tells two copies of a file apart, said the same way of both. */
const copyLine = (e: Edition) =>
  [
    `${e.files[0]?.name ?? editionName(e)} (${fileSize(e.sizeBytes)})`,
    e.addedAt &&
      `added ${new Date(e.addedAt).toLocaleString(undefined, { dateStyle: 'long', timeStyle: 'short' })}`,
    e.progress && `you’re ${pct(e.progress.fraction)}% in`,
  ]
    .filter(Boolean)
    .join(', ');

/**
 * Before the second copy of a file is deleted: the one that goes, and the ones that stay. Or why there is nothing to
 * delete. Read the book after the server was asked what goes with it: whatever changes from then on changes the mark.
 */
export function copyWords(
  { editions }: Pick<BookDetail, 'editions'>,
  editionId: string,
): { lines: string[] } | { unavailable: string } {
  const copy = editions.find((e) => e.id === editionId);
  if (!copy) return { unavailable: 'This copy is no longer in this book.' };
  // The copy that stays is of the same kind and format, and came with the book.
  const stays = editions.filter(
    (e) =>
      e.id !== copy.id &&
      e.kind === copy.kind &&
      e.format === copy.format &&
      !e.extent &&
      !e.addedBy &&
      !e.yours,
  );
  return stays.length
    ? { lines: [`Delete: ${copyLine(copy)}.`, ...stays.map((e) => `Keep: ${copyLine(e)}.`)] }
    : {
        unavailable: 'The other copy is no longer in this book. There is nothing to delete.',
      };
}

/** The server's own words for `changed` are for agents. */
export const NOT_DELETED = 'This changed while it was open. Nothing was deleted. Check it again.';

export function olderAudio(e: Edition) {
  const old = e.replacedFiles ?? [];
  if (!old.length) return undefined;
  const files = count(old.length, 'file');
  return {
    label: `Delete older audio (${files}, ${fileSize(old.reduce((n, f) => n + f.sizeBytes, 0))})…`,
    title: 'Delete the older audio?',
    text: `${count(old.length, 'older audio file')} ${old.length === 1 ? 'is' : 'are'} deleted. The current audio stays. This can’t be undone.`,
    done: 'Deleted the older audio.',
  };
}
