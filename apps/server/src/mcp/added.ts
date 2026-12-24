/** What agents are told after books or editions were added: names and ids to go on with. */
import type { BookSummary, Edition } from '@carrel/shared';
import type { PersonCtx } from '../services/context.js';
import { getEdition, summariesByIds } from '../services/books.js';
import type { LibraryResult } from '../services/library-jobs.js';
import { appLink } from '../services/text.js';
import type { AddedUnit } from '../worker/import.js';
import type { ScanResult } from '../worker/index.js';
import { chaptersCode } from './agree.js';
import { bookLine, count, editionLine, quoted } from './format.js';
import { idOf } from './ids.js';

async function doubts(ctx: PersonCtx, a: AddedUnit): Promise<string[]> {
  const out: string[] = [];
  if (a.noTitle)
    out.push(
      'The file doesn’t say what book it is, so its name was used as the title. Correct it with update_book.',
    );
  if (a.secondCopy)
    out.push(
      'The book already had an edition in this format, so this may be a second copy. Ask the user which to keep (list_needs_a_look).',
    );
  if (a.maybeSameAs) {
    const [other] = await summariesByIds(ctx, [a.maybeSameAs]);
    if (other)
      out.push(
        `It might be the same book as ${quoted(other.title)} (book_id: ${idOf('book', other.id)}). Ask the user, then settle it (list_needs_a_look).`,
      );
  }
  return out;
}

/** Who else sees what was just added, when the book is shared. */
export function whoSees(book: BookSummary | undefined, e: Edition): string {
  if (!book?.shared) return '';
  if (e.hidden)
    return (
      'The user shares this book. As with every new file there, only they see it. ' +
      `If they want everyone here to see it: set_edition_sharing with edition_id: ${idOf('edition', e.id)} and to: show.`
    );
  return e.yours
    ? e.shared
      ? 'Everyone who sees the book sees it.'
      : 'Only the user sees it. If they want others to see it: set_edition_sharing.'
    : 'The user shares this book, so everyone on this server sees what was added.';
}

/** So that a narration the user agreed to doesn't ask again at its next chapters. */
export async function laterChapters(ctx: PersonCtx, r: LibraryResult, e: Edition): Promise<string> {
  const code = r.agreed && e.kind === 'audiobook' && (await chaptersCode(ctx, e.id));
  return code
    ? `The user agreed to that for chapters added to it later too: add_chapter_audio takes the code ${code} for this edition.`
    : '';
}

/** After add_book, add_edition or add_chapter_audio. */
export async function addedText(ctx: PersonCtx, r: LibraryResult): Promise<string> {
  const e = await getEdition(ctx, r.editionId);
  const [book] = await summariesByIds(ctx, [e.bookId!]);
  const lines: string[] = [];
  if (!book || !r.book) lines.push(`Added ${editionLine(e)}`);
  else
    lines.push(
      r.book.newBook
        ? 'Added a new book:'
        : 'This book was already in the library, so the file was added to it as another edition:',
      bookLine(book),
      `Its new edition: ${editionLine(e)}`,
      ...(await doubts(ctx, r.book)),
    );
  lines.push(...[whoSees(book, e), await laterChapters(ctx, r, e)].filter(Boolean));
  if (book) lines.push(`In the app: ${appLink.book(ctx, book.id)}`);
  return lines.join('\n');
}

/** After scan_library: what was added, by name. */
export async function scanText(ctx: PersonCtx, r: ScanResult): Promise<string> {
  const books = new Map(
    (await summariesByIds(ctx, [...new Set(r.added.map((a) => a.bookId))])).map((b) => [b.id, b]),
  );
  const lines: string[] = [];
  for (const a of r.added) {
    const book = books.get(a.bookId);
    if (!book) continue; // removed since
    lines.push(
      `${bookLine(book)}${a.newBook ? '' : ' · joined this book as another edition'} · new edition_id: ${idOf('edition', a.editionId)}`,
      ...(await doubts(ctx, a)).map((d) => `  ${d}`),
    );
  }
  return [
    r.addedCount
      ? `Added ${count(r.addedCount, 'item')}:`
      : 'Nothing new found. Books are also added on their own soon after a file appears, so it may already be here: list_books with sort "added" shows the newest first.',
    ...lines,
    r.addedCount > r.added.length
      ? `…and ${count(r.addedCount - r.added.length, 'more item', 'more items')}. list_books with sort "added" shows them.`
      : '',
    r.forOthers
      ? `Added ${count(r.forOthers, 'item')} from other people’s folders to their own libraries.`
      : '',
    r.copies ? `${count(r.copies, 'second copy', 'second copies')} left out.` : '',
    r.unreadable ? `${count(r.unreadable, 'file')} couldn’t be read (see list_needs_a_look).` : '',
  ]
    .filter(Boolean)
    .join('\n');
}
