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
import { bookId, anId } from './read-tools.js';

/** What leaves someone's choice the way it was before it. */
const UNDO: Record<EditionSharing, EditionSharing> = {
  share: 'keep',
  keep: 'share',
  hide: 'show',
  show: 'hide',
};

export function registerSharingTools(env: ToolEnv) {
  const { ctx } = env;

  writeTool(
    env,
    'set_book_sharing',
    {
      title: 'Share books or stop sharing them',
      description:
        'Let everyone on this server see the user’s own books, or keep them to the user again. ' +
        'Sharing: everyone here can read, listen to and download them; the user’s highlights, cards, places and notes stay private, except summaries and notes they chose to share one by one, which the question lists. It can be undone here at any time, but not what people downloaded meanwhile. ' +
        'Stopping: only the user sees them. What other people added stays theirs, in books of their own; read-along between such a file and one of the user’s is deleted, and sharing again doesn’t bring that back. ' +
        callFirst,
      input: z.object({
        book_ids: z.array(bookId).min(1).max(SHARE_AT_ONCE),
        shared: z.boolean().describe('true: everyone here sees them; false: only the user'),
        code: agreedCode,
      }),
      annotations: { ...REPLACES, idempotentHint: true },
      asksEveryTime: true,
    },
    async (a) => {
      const tool = 'set_book_sharing';
      const { failed, already, asked, done } = await shareBooks(ctx, a.book_ids, a.shared, {
        mark: a.code,
      }).catch((e: unknown) => {
        throw asQuestion(e, tool, a.code);
      });
      if (!done!.books.length && !failed.length)
        return a.shared ? 'Everyone here sees that already.' : 'Only the user sees that already.';
      const words = done!.books.length ? [`${effectWords(cleanNames(done!)).done}.`] : [];
      // (As they were called in the question: one of them may be in the trash by now.)
      const names = (ids: string[]) =>
        cleanNames(asked!)
          .books.filter((b) => ids.includes(b.id))
          .map((b) => `${bookName(b)}, book_id: ${b.id}`);
      if (already.length) words.push('Like that already, so not done here:', ...names(already));
      if (failed.length)
        words.push(
          'Not done, since they changed just now or can’t be done at the moment. Ask again about:',
          ...names(failed),
        );
      return words.join('\n');
    },
  );

  writeTool(
    env,
    'set_edition_sharing',
    {
      title: 'Change who sees an edition or notes',
      description:
        'Change who sees one file, or one summary or notes, on a shared book: give edition_id or item_id. ' +
        'For a file the user added to someone else’s book: share (everyone who sees the book sees it, and can read, listen to and download it) or keep (only the user sees it again). ' +
        'For a file on a book the user shares, their own or one that someone added: hide (only the user sees it, and whoever added it) or show (everyone here). A book keeps at least one of the user’s own files that others can open. ' +
        'For a summary, chapter notes or study guide of the user’s: share (everyone who sees the book can read the newest version) or keep. For one that someone else shared on the user’s book: hide or show. ' +
        'Each can be undone with its opposite while the book is shared. To share a book, or stop: set_book_sharing. ' +
        callFirst,
      input: z.object({
        edition_id: anId.optional().describe('An edition_id from get_book'),
        item_id: anId.optional().describe('An item_id from get_book, for a summary or notes'),
        to: z.enum(['share', 'keep', 'hide', 'show']),
        code: agreedCode,
      }),
      annotations: { ...REPLACES, idempotentHint: true },
      asksEveryTime: true,
    },
    async (a) => {
      if (!a.edition_id === !a.item_id)
        throw badRequest('Give edition_id or item_id, one of them.');
      if (a.item_id) return changeItem(a.item_id, a.to, a.code);
      const editionId = a.edition_id!;
      const { book_id } = await seeEdition(ctx, editionId);
      const book = await bookDetail(ctx, book_id);
      const e = book.editions.find((x) => x.id === editionId);
      if (!e) throw notFound('Edition not found.');
      const can = editionSharing(book, e);
      if (can && UNDO[can] === a.to) return 'It’s like that already.';
      if (can !== a.to)
        throw badRequest(
          can
            ? `Who sees this file can only be changed with ${can}: ${e.yours ? 'the user added it to someone else’s book' : 'someone else added it to the user’s book'}.`
            : 'The user can’t change who sees this file by itself: they don’t share the book, or it isn’t theirs on someone else’s.',
        );
      const how = { mark: a.code };
      const did = await (
        a.to === 'share' || a.to === 'keep'
          ? shareEdition(ctx, e.id, a.to === 'share', how)
          : hideEdition(ctx, e.id, a.to === 'hide', how)
      ).catch((x: unknown) => {
        throw asQuestion(x, 'set_edition_sharing', a.code);
      });
      // (Someone else did it since.)
      if (did.already) return 'It’s like that already.';
      return [
        did.operation === 'setEditionSharing' && did.hiddenBy !== undefined
          ? `${quoted(did.hiddenBy)} sees it now. Nobody else does until they show it.`
          : did.operation === 'setEditionHidden' && !did.hidden && did.seenBy === 'you'
            ? 'It isn’t hidden any more, but only the user sees it for now: they don’t share the book. When they do, everyone here sees it too.'
            : EDITION_SHARING[a.to].done,
        ...(did.undo.how === 'opposite'
          ? [`To undo it: set_edition_sharing with to: ${UNDO[a.to]}.`]
          : []),
      ].join(' ');
    },
  );

  /** The same for a summary or notes, which are shared by themselves. */
  async function changeItem(id: string, to: EditionSharing, code: string | undefined) {
    const item = await getDerived(ctx, id);
    const book = await bookDetail(ctx, item.bookId);
    const can = derivedSharing(book, item);
    if (can && UNDO[can] === to) return 'It’s like that already.';
    if (can !== to)
      throw badRequest(
        can
          ? `Who reads this can only be changed with ${can}: ${item.by ? 'someone else shared it on the user’s book' : 'it’s the user’s own'}.`
          : 'The user can’t change who reads this: it’s a transcript or read-along, which goes with its files; or only they see the book; or it’s someone else’s on a book that isn’t the user’s.',
      );
    const how = { mark: code };
    const did = await (
      to === 'share' || to === 'keep'
        ? shareDerived(ctx, id, to === 'share', how)
        : hideDerived(ctx, id, to === 'hide', how)
    ).catch((x: unknown) => {
      throw asQuestion(x, 'set_edition_sharing', code);
    });
    if (did.already) return 'It’s like that already.';
    return [
      did.operation === 'setDerivedSharing' && did.hiddenBy !== undefined
        ? `${quoted(did.hiddenBy)} can read it now. Nobody else can until they show it.`
        : `${effectWords(cleanNames(did)).done}.`,
      ...(did.undo.how === 'opposite'
        ? [`To undo it: set_edition_sharing with to: ${UNDO[to]}.`]
        : []),
    ].join(' ');
  }
}
