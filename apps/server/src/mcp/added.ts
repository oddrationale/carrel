/** What agents are told after books or editions were added: names and ids to go on with. */
import type { BookSummary, Edition } from '@carrel/shared';
import type { PersonCtx } from '../services/context.js';
import { getEdition, summariesByIds } from '../services/books.js';
import type { LibraryResult } from '../services/library-jobs.js';
import { appLink } from '../services/text.js';
import type { AddedUnit } from '../worker/import.js';
import type { ScanResult } from '../worker/index.js';
import { chaptersCode } from './agree.js';
import { bookLine, count, editionLine, inApp, quoted } from './format.js';
import { idOf } from './ids.js';

async function doubts(ctx: PersonCtx, a: AddedUnit): Promise<string[]> {
  const out: string[] = [];
  if (a.noTitle)
    out.push(
      'The file has no title, so its file name is the title. Correct it with update_details.',
    );
  if (a.secondCopy)
    out.push(
      'This may be a second copy: the book already had an edition in this format. Ask the user which to keep (list_upkeep, needs_a_look).',
    );
  if (a.maybeSameAs) {
    const [other] = await summariesByIds(ctx, [a.maybeSameAs]);
    if (other)
      out.push(
        `It might be the same book as ${quoted(other.title)} (book_id: ${idOf('book', other.id)}). Ask the user (list_upkeep, needs_a_look).`,
      );
  }
  return out;
}

/** Who else sees what was just added, when the book is shared. */
export function whoSees(book: BookSummary | undefined, e: Edition): string {
  if (!book?.shared) return '';
  if (e.hidden)
    return (
      'The user shares this book, but only they see the new file. ' +
      `To show it to everyone, if they want that: set_sharing with edition_id: ${idOf('edition', e.id)} and shared: true.`
    );
  return e.yours
    ? e.shared
      ? 'Everyone who sees the book sees it.'
      : 'Only the user sees it. To share it, if they want that: set_sharing with its edition_id.'
    : 'The user shares this book, so everyone on this server sees the new file.';
}

/**
 * So that a narration the user agreed to doesn't ask again at its next chapters. Only in the call that had their yes:
 * `job_status` can come much later, or from another agent, when other people see it. (Carrel's own agent gets no code.)
 */
export async function laterChapters(ctx: PersonCtx, r: LibraryResult, e: Edition): Promise<string> {
  const code = r.agreed && e.kind === 'audiobook' && (await chaptersCode(ctx, e.id));
  return code
    ? `The user’s yes also covers chapters added later: send code ${code} with add_chapter_audio for this edition.`
    : '';
}

/** After add_book or add_chapter_audio. */
export async function addedText(ctx: PersonCtx, r: LibraryResult): Promise<string> {
  const e = await getEdition(ctx, r.editionId);
  const [book] = await summariesByIds(ctx, [e.bookId!]);
  const lines: string[] = [];
  if (!book || !r.book) lines.push(`Added ${editionLine(e)}`, inApp(appLink.book(ctx, e.bookId!)));
  else
    lines.push(
      r.book.newBook
        ? 'Added a new book:'
        : 'This book was already in the library. The file was added as another edition:',
      bookLine(book),
      inApp(appLink.book(ctx, book.id)),
      `New edition: ${editionLine(e)}`,
      ...(await doubts(ctx, r.book)),
    );
  lines.push(whoSees(book, e));
  return lines.filter(Boolean).join('\n');
}

/** After a scan: what was added, by name. */
export async function scanText(ctx: PersonCtx, r: ScanResult): Promise<string> {
  const books = new Map(
    (await summariesByIds(ctx, [...new Set(r.added.map((a) => a.bookId))])).map((b) => [b.id, b]),
  );
  const lines: string[] = [];
  for (const a of r.added) {
    const book = books.get(a.bookId);
    if (!book) continue; // removed since
    lines.push(
      `${bookLine(book)}${a.newBook ? '' : ' · added to this book as another edition'} · new edition_id: ${idOf('edition', a.editionId)}`,
      ...(await doubts(ctx, a)).map((d) => `  ${d}`),
    );
  }
  return [
    r.addedCount
      ? `Added ${count(r.addedCount, 'item')}:`
      : 'Nothing new found. Carrel also adds new files automatically, so it may already be here: search_library with sort "added" shows the newest first.',
    ...lines,
    r.addedCount > r.added.length
      ? `…and ${count(r.addedCount - r.added.length, 'more item', 'more items')}. search_library with sort "added" shows them.`
      : '',
    r.forOthers
      ? `Added ${count(r.forOthers, 'item')} from other people’s folders to their own libraries.`
      : '',
    r.copies ? `${count(r.copies, 'second copy', 'second copies')} skipped.` : '',
    r.unreadable
      ? `${count(r.unreadable, 'file')} can’t be read (see list_upkeep, needs_a_look).`
      : '',
  ]
    .filter(Boolean)
    .join('\n');
}
