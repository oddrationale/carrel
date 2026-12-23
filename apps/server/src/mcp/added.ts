/** What agents are told after books or editions were added: names and ids to go on with. */
import type { BookSummary, Edition } from '@carrel/shared';
import type { PersonCtx } from '../services/context.js';
import { getEdition, summariesByIds } from '../services/books.js';
import type { LibraryResult } from '../services/library-jobs.js';
import { appLink } from '../services/text.js';
import type { AddedUnit } from '../worker/import.js';
import type { ScanResult } from '../worker/index.js';
import { bookLine, count, editionLine } from './format.js';

async function doubts(ctx: PersonCtx, a: AddedUnit): Promise<string[]> {
  const out: string[] = [];
  if (a.noTitle)
    out.push(
      'The file doesn’t say what book it is, so its name was used as the title. Correct it with update_book.',
    );
  if (a.secondCopy)
    out.push(
      'The book already had an edition in this format, so this may be a second copy. It’s listed under Needs a look in the app.',
    );
  if (a.maybeSameAs) {
    const [other] = await summariesByIds(ctx, [a.maybeSameAs]);
    if (other)
      out.push(
        `It might be the same book as “${other.title}” (book_id: ${other.id}). The user can merge them under Needs a look in the app.`,
      );
  }
  return out;
}

/** Who else sees what was just added, when the book is shared. */
export function whoSees(book: BookSummary | undefined, e: Edition): string {
  if (!book?.shared) return '';
  return e.yours
    ? e.shared
      ? 'Everyone who sees the book sees it.'
      : 'Only the user sees it. They can share it in the app, on the book’s page.'
    : 'The user shares this book, so everyone on this server sees what was added.';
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
  if (whoSees(book, e)) lines.push(whoSees(book, e));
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
      `${bookLine(book)}${a.newBook ? '' : ' · joined this book as another edition'} · new edition_id: ${a.editionId}`,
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
    r.unreadable
      ? `${count(r.unreadable, 'file')} couldn’t be read (listed under Needs a look in the app).`
      : '',
  ]
    .filter(Boolean)
    .join('\n');
}
