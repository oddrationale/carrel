/** Who sees the user's books and files. The service asks first (services/sharing.ts), in the words of the apps. */
import { z } from 'zod';
import {
  bookName,
  derivedSharing,
  EDITION_SHARING,
  editionSharing,
  effectWords,
  SHARE_AT_ONCE,
  type EditionSharing,
} from '@carrel/shared';
import { seeEdition } from '../services/access.js';
import { bookDetail } from '../services/books.js';
import { getDerived } from '../services/derived.js';
import {
  hideDerived,
  hideEdition,
  shareBooks,
  shareDerived,
  shareEdition,
} from '../services/sharing.js';
import { badRequest, notFound } from '../lib/http.js';
import { cleanNames } from '../lib/names.js';
import { agreedCode, asQuestion, callFirst } from './agree.js';
import { REPLACES, writeTool, type ToolEnv } from './env.js';
import { quoted } from './format.js';
import { idOf } from './ids.js';
import { anId } from './read-tools.js';

export function registerSharingTools(env: ToolEnv) {
  const { ctx } = env;

  const ofBooks = async (a: { book_ids: string[]; shared: boolean; code?: string | undefined }) => {
    const { failed, already, asked, done } = await shareBooks(ctx, a.book_ids, a.shared, {
      mark: a.code,
    }).catch((e: unknown) => {
      throw asQuestion(e, 'set_sharing', a.code);
    });
    if (!done!.books.length && !failed.length)
      return a.shared ? 'Already shared with everyone.' : 'Already private.';
    const words = done!.books.length ? [`${effectWords(cleanNames(done!)).done}.`] : [];
    // (As they were called in the question: one of them may be in the trash by now.)
    const names = (ids: string[]) =>
      cleanNames(asked!)
        .books.filter((b) => ids.includes(b.id))
        .map((b) => `${bookName(b)}, book_id: ${idOf('book', b.id)}`);
    if (already.length) words.push('No change needed:', ...names(already));
    if (failed.length)
      words.push(
        'Not done, because they changed just now or can’t be changed at the moment. Ask the user again about:',
        ...names(failed),
      );
    return words.join('\n');
  };

  /** What the user can do about a file or notes has to be what they want: `shared` says only which way. */
  const fits = (can: EditionSharing, shared: boolean) =>
    (can === 'share' || can === 'show') === shared;
  const like = 'No change needed.';
  const toUndo = (undo: { how: string }, shared: boolean) =>
    undo.how === 'opposite' ? ` To undo it: set_sharing with shared: ${!shared}.` : '';

  const ofEdition = async (id: string, shared: boolean, code: string | undefined) => {
    const { book_id } = await seeEdition(ctx, id);
    const book = await bookDetail(ctx, book_id);
    const e = book.editions.find((x) => x.id === id);
    if (!e) throw notFound('Edition not found.');
    const can = editionSharing(book, e);
    if (!can)
      throw badRequest(
        'The user can’t change who sees this file. Either they don’t share the book, or someone else added the file to a book that isn’t the user’s.',
      );
    if (!fits(can, shared)) return like;
    const how = { mark: code };
    const did = await (
      can === 'share' || can === 'keep'
        ? shareEdition(ctx, e.id, shared, how)
        : hideEdition(ctx, e.id, !shared, how)
    ).catch((x: unknown) => {
      throw asQuestion(x, 'set_sharing', code);
    });
    // (Someone else did it since.)
    if (did.already) return like;
    return (
      (did.operation === 'setEditionSharing' && did.hiddenBy !== undefined
        ? `Shared with ${quoted(did.hiddenBy)} only. They hide it from others.`
        : did.operation === 'setEditionHidden' && !did.hidden && did.seenBy === 'you'
          ? 'No longer hidden. Others will see it when the user shares the book.'
          : EDITION_SHARING[can].done) + toUndo(did.undo, shared)
    );
  };

  /** The same for a summary or notes, which are shared by themselves. */
  const ofItem = async (id: string, shared: boolean, code: string | undefined) => {
    const item = await getDerived(ctx, id);
    const can = derivedSharing(await bookDetail(ctx, item.bookId), item);
    if (!can)
      throw badRequest(
        'The user can’t change who reads this. Either it is a transcript or read-along, which is shared with its files; or only the user sees the book; or someone else added it to a book that isn’t the user’s.',
      );
    if (!fits(can, shared)) return like;
    const how = { mark: code };
    const did = await (
      can === 'share' || can === 'keep'
        ? shareDerived(ctx, id, shared, how)
        : hideDerived(ctx, id, !shared, how)
    ).catch((x: unknown) => {
      throw asQuestion(x, 'set_sharing', code);
    });
    if (did.already) return like;
    return (
      (did.operation === 'setDerivedSharing' && did.hiddenBy !== undefined
        ? `Shared with ${quoted(did.hiddenBy)} only. They hide it from others.`
        : `${effectWords(cleanNames(did)).done}.`) + toUndo(did.undo, shared)
    );
  };

  writeTool(
    env,
    'set_sharing',
    {
      title: 'Share or stop sharing',
      description:
        'Change who on this server sees the user’s books, or one file, summary or notes on a shared book. ' +
        'Sharing books: everyone can read, listen to and download them. The user’s highlights, cards, places and notes stay private, except summaries and notes they shared one by one, which the question lists. ' +
        'Stopping: only the user sees them. Others keep what they added, in books of their own. Read-along between their files and the user’s is deleted, and sharing again doesn’t bring it back. ' +
        'A file on a book the user shares, added by the user or by someone else: everyone sees it, or only the user and the person who added it. At least one of the user’s own files must stay open to others. ' +
        'A file the user added to someone else’s book: everyone who sees the book, or only the user. ' +
        'A summary, chapter notes or a study guide of the user’s: everyone who sees the book can read the newest version, or only the user. One that someone else shared on the user’s book can be hidden from others. ' +
        'It can be undone, but what people downloaded stays with them.',
      asks: callFirst,
      input: z.object({
        book_ids: z.array(anId).min(1).max(SHARE_AT_ONCE).optional().describe('Either these'),
        edition_id: anId.optional().describe('or one file'),
        item_id: anId.optional().describe('or one summary or notes from get_book'),
        shared: z.boolean().describe('true: share; false: stop sharing'),
        code: agreedCode,
      }),
      annotations: { ...REPLACES, idempotentHint: true },
      asksEveryTime: true,
    },
    async ({ book_ids, edition_id, item_id, shared, code }) => {
      if ([book_ids, edition_id, item_id].filter(Boolean).length !== 1)
        throw badRequest('Send only one of book_ids, edition_id and item_id.');
      if (book_ids) return ofBooks({ book_ids, shared, code });
      return edition_id ? ofEdition(edition_id, shared, code) : ofItem(item_id!, shared, code);
    },
  );
}
