/**
 * What agents can take away: books, by way of the trash, and editions. And what Carrel wasn't sure of when it added
 * files (Needs a look). Who sees a book is in sharing-tools.ts.
 */
import { z } from 'zod';
import {
  bookName,
  deleteShelfText,
  effectWords,
  SHELF_ADD_MAX,
  type OfBooks,
} from '@carrel/shared';
import { bookDetail, summariesByIds } from '../services/books.js';
import type { PersonCtx } from '../services/context.js';
import {
  deleteShelf,
  listNeedsLook,
  resolveNeedsLook,
  type OpenLook,
} from '../services/catalog.js';
import { removeEdition, removeReplacedAudio } from '../services/editions.js';
import type { How, Together } from '../services/effects.js';
import { stopLibraryJob } from '../services/library-jobs.js';
import {
  deleteFromTrash,
  listTrash,
  restoreBook,
  trashBook,
  trashedByIds,
} from '../services/trash.js';
import { recordActivity } from '../services/tokens.js';
import { badRequest, conflict, HttpError, notFound } from '../lib/http.js';
import { log } from '../lib/log.js';
import { cleanNames } from '../lib/names.js';
import { agreedCode, agreedBooks, asQuestion, byline, callFirst, mustAgree } from './agree.js';
import { fullReadTool, mustNotHave, noteChange, REPLACES, writeTool, type ToolEnv } from './env.js';
import { bookLine, count, editionLine, moreFrom, plain, quoted, theShelf } from './format.js';
import { idOf } from './ids.js';
import { bookId, anId } from './read-tools.js';

const AT_ONCE = 100;

/**
 * One by one, so that a book that can't be done just now doesn't hold up the others. In Recent changes it's one line,
 * with the books that were done. `work` says false when there was nothing to do any more: someone else did that.
 */
async function each<B extends { effects: OfBooks; mark: string }>(
  books: B[],
  work: (id: string, how: How) => Promise<boolean | void>,
) {
  const done: B['effects'][] = [];
  const left: string[] = [];
  const together: Together = { done };
  let error: unknown;
  for (const { effects, mark } of books)
    try {
      if ((await work(effects.book.id, { mark, together })) === false)
        left.push(`${bookName(effects.book)}: it was like that already.`);
      else done.push(effects);
    } catch (e) {
      error ??= e;
      const known = e instanceof HttpError;
      if (!known) log.error('mcp: a book failed', { bookId: effects.book.id, error: String(e) });
      const why = !known
        ? 'something went wrong on the server.'
        : e.preview
          ? 'it changed just now. Ask again about it, without a code.'
          : e.message;
      left.push(`${bookName(effects.book)}: ${why}`);
    }
  if (!done.length && error) throw error;
  return { done, left: left.length ? ['Not done:', ...left] : [] };
}

export function registerBookTools(env: ToolEnv) {
  const { ctx } = env;
  const days = ctx.config.trashDays;

  // ---------------------------------------------------------------- the trash
  const inTrash = async (a: { limit: number; offset: number }) => {
    const { items } = await listTrash(ctx);
    if (!items.length) return 'The trash is empty.';
    const page = items.slice(a.offset, a.offset + a.limit);
    const end = a.offset + page.length;
    return [
      `${count(items.length, 'book')} in the trash${items.length > page.length ? `, ${a.offset + 1} to ${end} here` : ''}. move_to_trash with restore: true puts one back as it was.`,
      ...page.map(
        (b) =>
          `${bookLine(b)} · deleted ${b.trashedAt.slice(0, 10)}${b.deleteAfter ? ` · deleted for good after ${b.deleteAfter.slice(0, 10)}` : ''}`,
      ),
      moreFrom(end, items.length),
    ]
      .filter(Boolean)
      .join('\n');
  };
  const needsALook = async (a: { limit: number; offset: number }) => {
    const all = await listNeedsLook(ctx);
    if (!all.length) return 'Nothing needs a look.';
    const items = all.slice(a.offset, a.offset + a.limit);
    const ids = items.flatMap((n) => [n.bookId, n.candidateBookId]).filter((x) => x !== undefined);
    const books = new Map((await summariesByIds(ctx, [...new Set(ids)])).map((b) => [b.id, b]));
    return [
      `${count(all.length, 'thing needs', 'things need')} a look${items.length < all.length ? `, ${a.offset + 1} to ${a.offset + items.length} here` : ''}. Ask the user what to do with each.`,
      ...items.map((n) =>
        [
          `- ${quoted(n.title)}: ${plain(n.reason, 500)} · ${plain(n.caption ?? `from ${n.sourceLabel}`)} · item_id: ${idOf('look', n.id)}`,
          ...[n.bookId, n.candidateBookId].flatMap((id) => {
            const b = id && books.get(id);
            return b ? [`  ${bookLine(b)}`] : [];
          }),
          `  ${toDo(n)}`,
        ].join('\n'),
      ),
      moreFrom(a.offset + items.length, all.length),
    ]
      .filter(Boolean)
      .join('\n');
  };

  fullReadTool(
    env,
    'list_upkeep',
    {
      title: 'Look at the trash or what needs a look',
      description:
        'trash: the user’s deleted books, the last first, and when each goes for good. ' +
        'needs_a_look: what Carrel wasn’t sure of when it added files (second copies, books that might be the same, files it couldn’t read, books without details), and what to do about each.',
      input: z.object({
        show: z.enum(['trash', 'needs_a_look']),
        limit: z.number().int().min(1).max(200).default(25),
        offset: z.number().int().min(0).default(0),
      }),
    },
    (a) => (a.show === 'trash' ? inTrash(a) : needsALook(a)),
  );

  const restored = async (a: { book_ids: string[]; code?: string | undefined }) => {
    await allInTrash(env, a.book_ids);
    const books = await agreedBooks(env, 'move_to_trash', a.code, 'restoreBook', a.book_ids);
    const { done, left } = await each(books, (id, how) => restoreBook(ctx, id, how));
    const shared = done.filter((e) => e.seenBy === 'everyone').length;
    return [
      `${effectWords(done).done}.`,
      shared
        ? `The user shares ${done.length === 1 ? 'it' : `${shared} of them`}, so everyone on this server sees ${shared === 1 ? 'it' : 'them'} again.`
        : '',
      ...left,
    ]
      .filter(Boolean)
      .join('\n');
  };

  writeTool(
    env,
    'move_to_trash',
    {
      title: 'Move books to the trash, or back',
      description:
        'Delete the user’s own books: they leave the library and wait in the trash with their places, flashcards, notes and shelves. ' +
        `To undo it, use restore, or the user does it in Settings, Trash${days > 0 ? `, within ${days} days. After that they’re deleted for good` : ''}. ` +
        callFirst,
      input: z.object({
        book_ids: z.array(bookId).min(1).max(AT_ONCE),
        restore: z
          .boolean()
          .default(false)
          .describe('true: puts them back as they were. One that was shared is shared again'),
        code: agreedCode,
      }),
      annotations: { ...REPLACES, idempotentHint: true },
    },
    async (a) => {
      if (a.restore) return restored(a);
      const already = new Set((await trashedByIds(ctx, a.book_ids)).map((b) => b.id));
      const here = a.book_ids.filter((id) => !already.has(id));
      if (!here.length) return 'Already in the trash.';
      const books = await agreedBooks(env, 'move_to_trash', a.code, 'trashBook', here);
      const { done, left } = await each(books, (id, how) => trashBook(ctx, id, how));
      if (!done.length) return 'Already in the trash.';
      return [
        `${effectWords(done).done}.`,
        `To put ${done.length === 1 ? 'it' : 'them'} back: move_to_trash with restore: true and book_ids: ${done.map((e) => idOf('book', e.book.id)).join(', ')}`,
        ...left,
      ].join('\n');
    },
  );

  const booksGone = async (ids: string[], code: string | undefined) => {
    await allInTrash(env, ids);
    const books = await agreedBooks(env, 'delete_for_good', code, 'deleteTrashedBook', ids);
    const { done, left } = await each(books, (id, how) => deleteFromTrash(ctx, id, how));
    return [`${effectWords(done).done}.`, ...left].join('\n');
  };
  const editionGone = async (id: string, code: string | undefined) => {
    const { bookId, effects } = await removeEdition(ctx, id, { mark: code }).catch((e: unknown) => {
      throw e instanceof HttpError && e.code === 'last_edition'
        ? conflict('This is the book’s only edition. Use move_to_trash for the book instead.')
        : asQuestion(e, 'delete_for_good', code);
    });
    const { done } = effectWords(cleanNames(effects));
    const now = await bookNow(ctx, bookId);
    if (!now) return `${done}.`;
    return `${done}. What ${byline(now)} has now:\n${now.editions.map((x) => editionLine(x, now)).join('\n')}`;
  };
  const replacedAudioGone = async (id: string, code: string | undefined) => {
    const { effects } = await removeReplacedAudio(ctx, id, { mark: code }).catch((e: unknown) => {
      throw asQuestion(e, 'delete_for_good', code);
    });
    return `${effectWords(cleanNames(effects)).done}.`;
  };
  const shelfGone = async (id: string, code: string | undefined) => {
    const { books, ...shelf } = await deleteShelf(ctx, id, async (now, was) => {
      const what = `${theShelf(was)} with ${count(was.books.filter((b) => !b.trashed).length, 'book')}`;
      mustAgree(env, 'delete_for_good', code, {
        about: [id, was.books.map((b) => b.id)],
        words: [
          `${what.replace(/^t/, 'T')} is deleted. ${deleteShelfText(was)}`,
          `You can make it again, with the same books${was.shared ? ', as long as they are shared' : ''}.`,
        ],
      });
      await recordActivity(now, env.who, {
        tool: 'delete_shelf',
        client: env.agent,
        summary: `Deleted ${what}`,
        details: was.books
          .map(
            (b) =>
              `${quoted(b.title)}${b.authors ? ` by ${plain(b.authors)}` : ''}${b.trashed ? ' (in the trash)' : ''}`,
          )
          .join('\n'),
      });
    });
    // A book in the trash can't be put on a shelf, and one that can't be put there stops the others.
    const [here, trashed] = [books.filter((b) => !b.trashed), books.filter((b) => b.trashed)];
    const calls = Array.from({ length: Math.ceil(here.length / SHELF_ADD_MAX) }, (_, i) =>
      here.slice(i * SHELF_ADD_MAX, (i + 1) * SHELF_ADD_MAX).map((b) => b.id),
    );
    const again = `To make it again: add_to_shelf with new_shelf: ${quoted(shelf.name)}${shelf.shared ? ', shared: true' : ''}`;
    return [
      `Deleted ${theShelf(shelf)}.${books.length ? ' The books that were on it are as they were.' : ''}`,
      'Recent changes in the app (Settings, Connections) says what was on it.',
      calls.length
        ? `${again} and book_ids: ${calls.map((ids) => ids.map((id) => idOf('book', id)).join(', ')).join('\nand then with its shelf_id and book_ids: ')}`
        : '',
      trashed.length
        ? `${trashed.length === 1 ? 'One book on it is' : `${trashed.length} books on it are`} in the trash. move_to_trash with restore: true has to put ${trashed.length === 1 ? 'it' : 'them'} back before add_to_shelf takes ${trashed.length === 1 ? 'it' : 'them'}:\n${trashed.map((b) => `${quoted(b.title)} (book_id: ${idOf('book', b.id)})`).join('\n')}`
        : '',
    ]
      .filter(Boolean)
      .join('\n');
  };

  writeTool(
    env,
    'delete_for_good',
    {
      title: 'Delete for good',
      description:
        'Delete something for good. This can’t be undone: to have it again, its files have to be added again. ' +
        'books: books in the trash, with their files, places, notes and flashcards. Never only to tidy up: ' +
        `they leave the trash by themselves${days > 0 ? ` after ${days} days` : ' only when the user empties it'}. ` +
        'edition: one edition of a book, with its places, read-along, transcript and what was made about its chapters; for a book’s only one, use move_to_trash. ' +
        'replaced_audio: recordings of an audiobook that newer ones replaced. shelf: a shelf; its books stay. One of the shared library is gone for everyone, and only the user who made it or runs the server can delete it. ' +
        callFirst,
      input: z.object({
        what: z.enum(['books', 'edition', 'replaced_audio', 'shelf']),
        book_ids: z.array(anId).min(1).max(AT_ONCE).optional(),
        edition_id: anId.optional().describe('For edition or replaced_audio'),
        shelf_id: anId.optional(),
        code: agreedCode,
      }),
      // (Once it's gone, the same call says that it isn't there.)
      annotations: { ...REPLACES, idempotentHint: true },
      asksEveryTime: true,
    },
    async ({ what, book_ids, edition_id, shelf_id, code }) => {
      // What it says and which id it sends have to be about the same thing: this can't be undone.
      const sent = { book_ids, edition_id, shelf_id };
      const its =
        ({ books: 'book_ids', shelf: 'shelf_id' } as const)[what as string] ?? 'edition_id';
      const why = `For ${what}, send ${its} and no other id.`;
      mustNotHave({ ...sent, [its]: undefined }, why);
      if (!sent[its as keyof typeof sent]) throw badRequest(why);
      if (what === 'books') return booksGone(book_ids!, code);
      if (what === 'shelf') return shelfGone(shelf_id!, code);
      return what === 'edition'
        ? editionGone(edition_id!, code)
        : replacedAudioGone(edition_id!, code);
    },
  );

  // ---------------------------------------------------------------- needs a look

  writeTool(
    env,
    'settle_needs_a_look',
    {
      title: 'Take something off the list',
      description:
        'Take an item off the list of what needs a look, because the user wants to leave it as it is. Nothing else changes, and it doesn’t come back.',
      input: z.object({ item_id: anId.describe('From list_upkeep') }),
      takes: { item_id: 'look' },
      // (Again, it says there is no such item.)
      annotations: { ...REPLACES, idempotentHint: true },
    },
    async (a) => {
      const n = (await listNeedsLook(ctx)).find((x) => x.id === a.item_id);
      if (!n) throw notFound('There is no such item. It may be settled already.');
      await resolveNeedsLook(ctx, n.id, 'dismiss');
      await noteChange(env, 'settle_needs_a_look', `Left ${quoted(n.title)} as it is`, n.bookId);
      return `Took ${quoted(n.title)} off the list. It stays as it is.`;
    },
  );

  // ---------------------------------------------------------------- jobs
  writeTool(
    env,
    'stop_job',
    {
      title: 'Stop a job',
      description:
        'Stop a job that is waiting to add files. Nothing is added then; the files stay uploaded for a day. One that already runs goes on to the end.',
      input: z.object({
        job_id: anId,
      }),
      annotations: { ...REPLACES, idempotentHint: true },
    },
    async (a) => {
      const { job, stopped } = await stopLibraryJob(ctx, a.job_id);
      const label = plain(job.label);
      if (!stopped) return `It’s over already: ${label} (${job.status}).`;
      await noteChange(env, 'stop_job', `Stopped: ${label}`, job.bookId);
      return `Stopped: ${label}.`;
    },
  );
}

/** For the answer when something is done. Someone may have put the book in the trash since: that's no failure. */
const bookNow = (ctx: PersonCtx, id: string) => bookDetail(ctx, id).catch(() => null);

/** Fails unless all of these books are in the user's trash. */
async function allInTrash({ ctx }: ToolEnv, ids: string[]): Promise<void> {
  const books = await trashedByIds(ctx, [...new Set(ids)]);
  if (books.length < new Set(ids).size)
    throw notFound(
      ids.length === 1
        ? 'That book isn’t in the trash.'
        : 'Not all of these are in the trash, so nothing was changed. See list_upkeep.',
    );
}

function toDo(n: OpenLook): string {
  const leave = 'settle_needs_a_look takes it off the list.';
  if (n.kind === 'uncertain_match' && n.bookId && n.candidateBookId)
    return `If it’s the same book: move_files with book_id: ${idOf('book', n.candidateBookId)}, from_book_ids: ${idOf('book', n.bookId)} and as: same_book. If not, ${leave}`;
  if (n.kind === 'duplicate' && n.editionId)
    return `To delete this copy: delete_for_good with what: edition and edition_id: ${idOf('edition', n.editionId)}. The other copy stays. To keep both, ${leave}`;
  if (n.kind === 'missing_details') return `Correct its details with update_details. Then ${leave}`;
  return `Nothing has to be done: ${leave}`;
}
