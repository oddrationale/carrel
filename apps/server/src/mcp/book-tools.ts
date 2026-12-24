/**
 * What agents can take away: books, by way of the trash, and editions. And what Carrel wasn't sure of when it added
 * files (Needs a look). Who sees a book is in sharing-tools.ts.
 */
import { z } from 'zod';
import { editionName, othersKeep, type BookSummary } from '@carrel/shared';
import { changeBook, changeEdition } from '../services/access.js';
import { bookDetail, getEdition, stateOfBooks, summariesByIds } from '../services/books.js';
import type { Check, PersonCtx } from '../services/context.js';
import { openLooks, resolveNeedsLook, type OpenLook } from '../services/catalog.js';
import { itemsWithEdition } from '../services/derived.js';
import { isOnlyEdition, removeEdition, removeReplacedAudio } from '../services/editions.js';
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
import {
  agreedCode,
  asAsked,
  askAboutJoining,
  byline,
  mustAgree,
  named,
  othersLose,
  staysHidden,
  syncedWith,
  takenOutAgain,
  which,
} from './agree.js';
import { fullReadTool, noteChange, REPLACES, writeTool, type ToolEnv } from './env.js';
import { bookLine, count, editionLine, fileSize, kindLabel, plain, quoted } from './format.js';
import { bookId, uuid } from './read-tools.js';

const AT_ONCE = 100;
const editionId = uuid.describe('An edition_id from get_book');

const ifShared = (b: BookSummary) => (b.shared ? 'you share it' : '');

/** One by one, so that a book that can't be done just now doesn't hold up the others. */
async function each(books: BookSummary[], work: (id: string) => Promise<void>) {
  const done: BookSummary[] = [];
  const left: string[] = [];
  let error: unknown;
  for (const b of books)
    try {
      await work(b.id);
      done.push(b);
    } catch (e) {
      error ??= e;
      const known = e instanceof HttpError;
      if (!known) log.error('mcp: a book failed', { bookId: b.id, error: String(e) });
      left.push(`${byline(b)}: ${known ? e.message : 'something went wrong on the server.'}`);
    }
  if (!done.length) throw error;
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
      const ids = [...new Set(a.book_ids)];
      const asked = await stateOfBooks(ctx, ids);
      const already = new Set((await trashedByIds(ctx, ids)).map((b) => b.id));
      const here = ids.filter((id) => !already.has(id));
      // All of them first, so one that isn't theirs doesn't leave the rest half done.
      for (const id of here) await changeBook(ctx, id);
      const books = await summariesByIds(ctx, here);
      if (!books.length) return 'Already in the trash.';
      const one = books.length === 1;
      const shared = books.filter((b) => b.shared);
      mustAgree(env, 'move_to_trash', a.code, {
        about: [...asked],
        words: [
          `${named(books)} ${one ? 'leaves your library.' : 'leave your library:'}`,
          ...which(books, ifShared),
          `${one ? 'It waits' : 'They wait'} in the trash with ${one ? 'its' : 'their'} places, flashcards and shelves, so you can put ${one ? 'it' : 'them'} back${days > 0 ? ` for ${days} days. Then ${one ? 'it’s' : 'they’re'} deleted for good` : ''}.`,
          shared.length
            ? `You share ${one ? 'it' : `${shared.length} of them`}. Nobody else here sees ${shared.length === 1 ? 'it' : 'those'} in the trash. Once deleted for good: ${othersKeep(shared.length).replace(/^W/, 'w')}`
            : '',
        ],
      });
      const { done, left } = await each(books, (id) => trashBook(ctx, id, asAsked(asked)(id)));
      await noteChange(
        env,
        'move_to_trash',
        `Moved ${named(done)} to the trash`,
        done.length === 1 ? done[0]!.id : undefined,
        which(done),
      );
      return [
        `Moved ${named(done)} to the trash.`,
        `To put ${done.length === 1 ? 'it' : 'them'} back: restore_from_trash with book_ids: ${done.map((b) => b.id).join(', ')}`,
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
      const asked = await stateOfBooks(ctx, a.book_ids);
      const books = await inTrash(env, a.book_ids);
      const seen = books.filter((b) => b.shared);
      const others = books.filter((b) => !b.shared);
      if (seen.length)
        mustAgree(env, 'restore_from_trash', a.code, {
          about: [...asked],
          words: [
            `You share ${named(seen)}${seen.length > 1 ? ':' : '.'}`,
            ...which(seen),
            `Back in your library, everyone on this server sees ${seen.length === 1 ? 'it' : 'them'} again and can read, listen to and download ${seen.length === 1 ? 'it' : 'them'}.`,
            ...(await staysHidden(ctx, seen)),
            others.length > 0 && `Only you see ${named(others)}${others.length > 1 ? ':' : '.'}`,
            ...which(others),
          ],
        });
      // (Also without a question: one that was private then may be shared by now.)
      const { done, left } = await each(books, (id) => restoreBook(ctx, id, asAsked(asked)(id)));
      await noteChange(
        env,
        'restore_from_trash',
        `Put ${named(done)} back from the trash`,
        done.length === 1 ? done[0]!.id : undefined,
        which(done),
      );
      const shared = done.filter((b) => b.shared).length;
      return [
        `Put ${named(done)} back in the library.`,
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
      const asked = await stateOfBooks(ctx, a.book_ids);
      const books = await inTrash(env, a.book_ids);
      const one = books.length === 1;
      const shared = books.filter((b) => b.shared).length;
      mustAgree(env, 'delete_for_good', a.code, {
        about: [...asked],
        words: [
          `${named(books)} and ${one ? 'its' : 'their'} places, notes and flashcards are deleted, with Carrel’s ${one ? 'copy' : 'copies'} in the library folder. This can’t be undone.`,
          ...which(books, (b) => (b.shared ? 'you shared it' : '')),
          shared ? `You shared ${one ? 'it' : `${shared} of them`}. ${othersKeep(shared)}` : '',
          'The original files in your sources aren’t touched.',
        ],
      });
      const { done, left } = await each(books, (id) =>
        deleteFromTrash(ctx, id, asAsked(asked)(id)),
      );
      await noteChange(
        env,
        'delete_for_good',
        `Deleted ${named(done)} for good`,
        undefined,
        which(done),
      );
      return [`Deleted ${named(done)} for good.`, ...left].join('\n');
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
      const { book_id } = await changeEdition(ctx, a.edition_id);
      if (await isOnlyEdition(ctx, a.edition_id))
        throw conflict('This is the book’s only edition. Use move_to_trash for the book instead.');
      let name = '';
      const check: Check = async (now) => {
        const about = [...(await stateOfBooks(now, [book_id]))];
        const book = await bookDetail(now, book_id);
        const e = await getEdition(now, a.edition_id);
        name = `${quoted(e.title)} (${[plain(editionName({ ...e, extent: 'full' })), fileSize(e.sizeBytes)].join(', ')})`;
        const items = await itemsWithEdition(now, e.id);
        const synced = syncedWith(book, e, items);
        const made = items.filter((d) => !['read_along', 'transcript'].includes(d.kind));
        const goes = [
          `your ${e.kind === 'audiobook' ? 'listening' : 'reading'} place in it`,
          synced.length > 0 &&
            `its read-along with ${synced.map((x) => quoted(x.title)).join(', ')}`,
          items.some((d) => d.kind === 'transcript') && 'its transcript',
          made.length > 0 &&
            `what you have about its chapters, all versions of it: ${made.map((d) => `${quoted(d.title)} (${plain(kindLabel(d.kind))})`).join(', ')}`,
        ].filter(Boolean);
        mustAgree(env, 'remove_edition', a.code, {
          about: [e.id, about],
          words: [
            `${name} is deleted from ${byline(book)}, with ${goes.join('; ')}.`,
            await othersLose(now, book, e),
            'This can’t be undone.',
            e.provenance?.madeBy === 'import' &&
              'The original in your sources isn’t touched, and Carrel won’t import it again.',
          ],
        });
      };
      await removeEdition(ctx, a.edition_id, check);
      await noteChange(env, 'remove_edition', `Removed the edition ${name}`, book_id);
      const now = await bookNow(ctx, book_id);
      if (!now) return `Removed ${name}.`;
      return `Removed ${name}. What ${byline(now)} has now:\n${now.editions.map((x) => editionLine(x, now)).join('\n')}`;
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
      const { book_id } = await changeEdition(ctx, a.edition_id);
      const now = await getEdition(ctx, a.edition_id);
      if (!now.replacedFiles?.length) return `${quoted(now.title)} has no older audio.`;
      let what = '';
      await removeReplacedAudio(ctx, a.edition_id, async (now) => {
        const about = [...(await stateOfBooks(now, [book_id]))];
        const e = await getEdition(now, a.edition_id);
        const old = e.replacedFiles ?? [];
        const size = fileSize(old.reduce((n, f) => n + f.sizeBytes, 0));
        const [book] = await summariesByIds(now, [book_id]);
        what = `${count(old.length, 'older audio file')} of ${quoted(e.title)} in ${byline(book!)} (${size})`;
        mustAgree(env, 'remove_replaced_audio', a.code, {
          about: [e.id, about, old.map((f) => f.id)],
          words: [
            `${what} ${old.length === 1 ? 'is' : 'are'} deleted:`,
            ...old.map((f) => quoted(f.name)),
            'What plays now stays. This can’t be undone.',
          ],
        });
      });
      await noteChange(env, 'remove_replaced_audio', `Removed ${what}`, book_id);
      return `Removed ${what}.`;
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
      const items = await openLooks(ctx);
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
      const n = (await openLooks(ctx)).find((x) => x.id === a.item_id);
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

/** The books, all of them in the user's trash. */
async function inTrash({ ctx }: ToolEnv, ids: string[]): Promise<BookSummary[]> {
  const books = await trashedByIds(ctx, [...new Set(ids)]);
  if (books.length < new Set(ids).size)
    throw notFound(
      ids.length === 1
        ? 'That book isn’t in the trash.'
        : 'Not all of these are in the trash, so nothing was changed. See list_trash.',
    );
  return books;
}

function toDo(n: OpenLook): string {
  const leave = 'settle_needs_a_look with leave_as_is takes it off the list.';
  if (n.kind === 'uncertain_match' && n.candidateBookId)
    return `If it’s the same book: settle_needs_a_look with same_book. If not, ${leave}`;
  if (n.kind === 'duplicate' && n.editionId)
    return `To delete the second copy: remove_edition with edition_id ${n.editionId}. To keep both, ${leave}`;
  if (n.kind === 'missing_details') return `Correct its details with update_book. Then ${leave}`;
  return `Nothing has to be done: ${leave}`;
}
