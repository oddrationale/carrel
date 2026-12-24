/**
 * What agents can take away: books, by way of the trash, and editions. And what Carrel wasn't sure of when it added
 * files (Needs a look). Who sees a book is in sharing-tools.ts.
 */
import { z } from 'zod';
import { bookName, effectWords, type OfBooks } from '@carrel/shared';
import { bookDetail, summariesByIds } from '../services/books.js';
import type { PersonCtx } from '../services/context.js';
import { listNeedsLook, resolveNeedsLook, type OpenLook } from '../services/catalog.js';
import { removeEdition, removeReplacedAudio } from '../services/editions.js';
import type { How, Together } from '../services/effects.js';
import { stopLibraryJob } from '../services/library-jobs.js';
import { appLink } from '../services/text.js';
import {
  deleteFromTrash,
  listTrash,
  restoreBook,
  trashBook,
  trashedByIds,
} from '../services/trash.js';
import { badRequest, conflict, HttpError, notFound } from '../lib/http.js';
import { log } from '../lib/log.js';
import { cleanNames } from '../lib/names.js';
import {
  agreedCode,
  agreedBooks,
  asQuestion,
  askAboutJoining,
  byline,
  mustAgree,
  takenOutAgain,
} from './agree.js';
import { fullReadTool, noteChange, REPLACES, writeTool, type ToolEnv } from './env.js';
import { bookLine, count, editionLine, plain, quoted } from './format.js';
import { bookId, uuid } from './read-tools.js';

const AT_ONCE = 100;
const editionId = uuid.describe('An edition_id from get_book');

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
  fullReadTool(
    env,
    'list_trash',
    {
      title: 'Look in the trash',
      description:
        'The books in the user’s trash, the last deleted first, and when each is deleted for good.',
      input: z.object({
        limit: z.number().int().min(1).max(200).default(50),
        offset: z.number().int().min(0).default(0).describe('Skip this many (for the next page)'),
      }),
    },
    async (a) => {
      const { items } = await listTrash(ctx);
      if (!items.length) return 'The trash is empty.';
      const page = items.slice(a.offset, a.offset + a.limit);
      const end = a.offset + page.length;
      return [
        `${count(items.length, 'book')} in the trash${items.length > page.length ? `, ${a.offset + 1} to ${end} here` : ''}. restore_from_trash puts one back as it was.`,
        ...page.map(
          (b) =>
            `${bookLine(b)} · deleted ${b.trashedAt.slice(0, 10)}${b.deleteAfter ? ` · deleted for good after ${b.deleteAfter.slice(0, 10)}` : ''}`,
        ),
        end < items.length ? `More with offset ${end}.` : '',
      ]
        .filter(Boolean)
        .join('\n');
    },
  );

  writeTool(
    env,
    'move_to_trash',
    {
      title: 'Move books to the trash',
      description:
        'Delete the user’s own books: they leave the library and wait in the trash with their places, flashcards, notes and shelves. ' +
        `To undo it, use restore_from_trash, or the user does it in Settings, Trash${days > 0 ? `, within ${days} days. After that they’re deleted for good` : ''}. ` +
        'First tell the user which books these are, by name, and how many, and wait for their yes. If they share one, nobody else on the server sees it any more: say that too.',
      input: z.object({
        book_ids: z.array(bookId).min(1).max(AT_ONCE),
        code: agreedCode,
      }),
      annotations: { ...REPLACES, idempotentHint: true },
    },
    async (a) => {
      const already = new Set((await trashedByIds(ctx, a.book_ids)).map((b) => b.id));
      const here = a.book_ids.filter((id) => !already.has(id));
      if (!here.length) return 'Already in the trash.';
      const books = await agreedBooks(env, 'move_to_trash', a.code, 'trashBook', here);
      const { done, left } = await each(books, (id, how) => trashBook(ctx, id, how));
      if (!done.length) return 'Already in the trash.';
      return [
        `${effectWords(done).done}.`,
        `To put ${done.length === 1 ? 'it' : 'them'} back: restore_from_trash with book_ids: ${done.map((e) => e.book.id).join(', ')}`,
        ...left,
      ].join('\n');
    },
  );

  writeTool(
    env,
    'restore_from_trash',
    {
      title: 'Put books back from the trash',
      description:
        'Put books from the trash back in the library with their places, flashcards, notes and shelves. ' +
        'One that the user shared is shared again, so everyone on the server sees it: then nothing is done until the user agreed to that. To undo it, use move_to_trash.',
      input: z.object({
        book_ids: z.array(uuid.describe('A book_id from list_trash')).min(1).max(AT_ONCE),
        code: agreedCode,
      }),
      // (It takes nothing away, but what was shared is seen by everyone again.)
      annotations: { ...REPLACES, idempotentHint: true },
    },
    async (a) => {
      await allInTrash(env, a.book_ids);
      const tool = 'restore_from_trash';
      const books = await agreedBooks(env, tool, a.code, 'restoreBook', a.book_ids);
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
    },
  );

  writeTool(
    env,
    'delete_for_good',
    {
      title: 'Delete books in the trash for good',
      description:
        'Delete books that are in the trash for good, with Carrel’s copy of their files, their places, notes and flashcards. Nobody can undo this: to have a book again, its file has to be added again, and the rest is lost. ' +
        'The original files in the user’s source folders stay. First tell the user the name of each book, how many they are and that it can’t be undone, and wait for their yes to exactly these. ' +
        'Never do it only to tidy up: books leave the trash by themselves' +
        (days > 0 ? ` after ${days} days.` : ' only when the user empties it.'),
      input: z.object({
        book_ids: z.array(uuid.describe('A book_id from list_trash')).min(1).max(AT_ONCE),
        code: agreedCode,
      }),
      annotations: { ...REPLACES, idempotentHint: true },
      asksEveryTime: true,
    },
    async (a) => {
      await allInTrash(env, a.book_ids);
      const tool = 'delete_for_good';
      const books = await agreedBooks(env, tool, a.code, 'deleteTrashedBook', a.book_ids);
      const { done, left } = await each(books, (id, how) => deleteFromTrash(ctx, id, how));
      return [`${effectWords(done).done}.`, ...left].join('\n');
    },
  );

  // ---------------------------------------------------------------- editions
  writeTool(
    env,
    'remove_edition',
    {
      title: 'Remove an edition',
      description:
        'Delete one edition of a book, such as a second copy or an old narration: its files in Carrel, the places in it, its read-along and transcript, and the notes and other things made about its chapters. The book and its other editions stay. Nobody can undo this: the file has to be added again, and the rest is lost. ' +
        'First tell the user which edition of which book it is, what goes with it, that everyone loses it when it’s shared, and that it can’t be undone, and wait for their yes. ' +
        'A book’s only edition can’t be removed: use move_to_trash for the book.',
      input: z.object({ edition_id: editionId, code: agreedCode }),
      // (Again, it says there is no such edition.)
      annotations: { ...REPLACES, idempotentHint: true },
      asksEveryTime: true,
    },
    async (a) => {
      const { bookId, effects } = await removeEdition(ctx, a.edition_id, { mark: a.code }).catch(
        (e: unknown) => {
          throw e instanceof HttpError && e.code === 'last_edition'
            ? conflict('This is the book’s only edition. Use move_to_trash for the book instead.')
            : asQuestion(e, 'remove_edition', a.code);
        },
      );
      const { done } = effectWords(cleanNames(effects));
      const now = await bookNow(ctx, bookId);
      if (!now) return `${done}.`;
      return `${done}. What ${byline(now)} has now:\n${now.editions.map((x) => editionLine(x, now)).join('\n')}`;
    },
  );

  writeTool(
    env,
    'remove_replaced_audio',
    {
      title: 'Remove older audio',
      description:
        'Delete the audio that newer chapter audio replaced (add_chapter_audio with replace keeps it), to free up space. What plays now stays. Nobody can undo this: a chapter’s older recording can’t be put back afterwards. ' +
        'First tell the user of which audiobook, how many files and how much space, and that it can’t be undone, and wait for their yes. get_download_links lists these files.',
      input: z.object({ edition_id: editionId, code: agreedCode }),
      annotations: { ...REPLACES, idempotentHint: true },
      asksEveryTime: true,
    },
    async (a) => {
      const tool = 'remove_replaced_audio';
      const { effects } = await removeReplacedAudio(ctx, a.edition_id, { mark: a.code }).catch(
        (e: unknown) => {
          throw asQuestion(e, tool, a.code);
        },
      );
      return `${effectWords(cleanNames(effects)).done}.`;
    },
  );

  // ---------------------------------------------------------------- needs a look
  fullReadTool(
    env,
    'list_needs_a_look',
    {
      title: 'What needs a look',
      description:
        'What Carrel wasn’t sure of when it added files: second copies, books that might be the same, files it couldn’t read, and books without details. With what to do about each.',
      input: z.object({}),
    },
    async () => {
      const items = await listNeedsLook(ctx);
      if (!items.length) return 'Nothing needs a look.';
      const ids = items
        .flatMap((n) => [n.bookId, n.candidateBookId])
        .filter((x) => x !== undefined);
      const books = new Map((await summariesByIds(ctx, [...new Set(ids)])).map((b) => [b.id, b]));
      return [
        `${count(items.length, 'thing needs', 'things need')} a look. Ask the user what to do with each.`,
        ...items.map((n) =>
          [
            `- ${quoted(n.title)}: ${plain(n.reason, 500)} · ${plain(n.caption ?? `from ${n.sourceLabel}`)} · item_id: ${n.id}`,
            ...[n.bookId, n.candidateBookId].flatMap((id) => {
              const b = id && books.get(id);
              return b ? [`  ${bookLine(b)}`] : [];
            }),
            `  ${toDo(n)}`,
          ].join('\n'),
        ),
      ].join('\n');
    },
  );

  writeTool(
    env,
    'settle_needs_a_look',
    {
      title: 'Settle what needs a look',
      description:
        'Settle an item from list_needs_a_look, as the user decided. same_book: join the book into the one it might be the same as; its files, places, flashcards and notes move along, and the other takes its place on the user’s shelves. separate_edition takes a file out again with the notes made only from it, but the flashcards and other notes stay, and it’s on no shelf then. ' +
        'leave_as_is: take the item off the list and change nothing else; it doesn’t come back. ' +
        'When joining would change who sees the book, nothing is done until the user agreed to that. To delete a second copy, use remove_edition.',
      input: z.object({
        item_id: uuid.describe('An item_id from list_needs_a_look'),
        as: z.enum(['same_book', 'leave_as_is']),
        code: agreedCode,
      }),
      // (Again, it says there is no such item.)
      annotations: { ...REPLACES, idempotentHint: true },
    },
    async (a) => {
      const n = (await listNeedsLook(ctx)).find((x) => x.id === a.item_id);
      if (!n) throw notFound('There is no such item. It may be settled already.');
      if (a.as === 'leave_as_is') {
        await resolveNeedsLook(ctx, n.id, 'dismiss');
        await noteChange(env, 'settle_needs_a_look', `Left ${quoted(n.title)} as it is`, n.bookId);
        return `Took ${quoted(n.title)} off the list. It stays as it is.`;
      }
      if (n.kind !== 'uncertain_match' || !n.bookId || !n.candidateBookId)
        throw badRequest(`This isn’t about two books that might be the same. ${toDo(n)}`);
      const [from, into] = await summariesByIds(ctx, [n.bookId, n.candidateBookId]);
      if (!from || !into) throw notFound('One of the two books isn’t in the library any more.');
      let shelves: string[] = [];
      await resolveNeedsLook(ctx, n.id, 'merge', async (now) => {
        const j = await askAboutJoining(now, [from.id], into.id, a.as);
        shelves = j.shelves;
        if (j.question)
          mustAgree(env, 'settle_needs_a_look', a.code, {
            ...j.question,
            about: [n.id, j.question.about],
          });
      });
      await noteChange(
        env,
        'settle_needs_a_look',
        `Moved ${byline(from)} into ${byline(into)}`,
        into.id,
        shelves,
      );
      const said = ['Moved.', ...shelves, takenOutAgain(into)].join('\n');
      const b = await bookNow(ctx, into.id);
      if (!b) return said;
      return `${said}\n${b.editions.map((e) => editionLine(e, b)).join('\n')}\nIn the app: ${appLink.book(ctx, b.id)}`;
    },
  );

  // ---------------------------------------------------------------- jobs
  writeTool(
    env,
    'stop_job',
    {
      title: 'Stop a job',
      description:
        'Stop a job that is waiting to add files, before it starts. Nothing is added then. One that already runs goes on to the end. To undo it, add the files again; they stay uploaded for a day.',
      input: z.object({
        job_id: uuid.describe('A job_id that a tool answered with, or from get_book'),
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
        : 'Not all of these are in the trash, so nothing was changed. See list_trash.',
    );
}

function toDo(n: OpenLook): string {
  const leave = 'settle_needs_a_look with leave_as_is takes it off the list.';
  if (n.kind === 'uncertain_match' && n.candidateBookId)
    return `If it’s the same book: settle_needs_a_look with same_book. If not, ${leave}`;
  if (n.kind === 'duplicate' && n.editionId)
    return `To remove this copy, which deletes it: remove_edition with edition_id ${n.editionId}. The other copy stays. To keep both, ${leave}`;
  if (n.kind === 'missing_details') return `Correct its details with update_book. Then ${leave}`;
  return `Nothing has to be done: ${leave}`;
}
