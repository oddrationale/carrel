/** Who sees the user's books and files. The service asks first (services/sharing.ts), in the words of the apps. */
import { z } from 'zod';
import {
  bookName,
  EDITION_SHARING,
  editionSharing,
  effectWords,
  SHARE_AT_ONCE,
  type EditionSharing,
} from '@carrel/shared';
import { seeEdition } from '../services/access.js';
import { bookDetail } from '../services/books.js';
import { hideEdition, shareBooks, shareEdition } from '../services/sharing.js';
import { badRequest, notFound } from '../lib/http.js';
import { cleanNames } from '../lib/names.js';
import { agreedCode, asQuestion } from './agree.js';
import { REPLACES, writeTool, type ToolEnv } from './env.js';
import { quoted } from './format.js';
import { bookId, uuid } from './read-tools.js';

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
        'Sharing: everyone here can read, listen to and download them; the user’s notes, highlights, cards and places stay private. It can be undone here at any time, but not what people downloaded meanwhile. ' +
        'Stopping: only the user sees them. What other people added stays theirs, in books of their own; read-along between such a file and one of the user’s is deleted, and sharing again doesn’t bring that back. ' +
        'First tell the user which books, by name, how many, and what the above means for other people, and wait for their yes.',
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
      title: 'Change who sees an edition',
      description:
        'Change who sees a file that someone added to a shared book. For a file the user added to someone else’s book: share (everyone who sees the book sees it, and can read, listen to and download it) or keep (only the user sees it again). ' +
        'For a file that someone else added to the user’s book: hide (nobody sees it but the user and whoever added it) or show (everyone again). Each can be undone with its opposite, but for showing a hidden file of the user’s own: one that an agent added before they were asked, or whose adder has left the server. ' +
        'What came with a book is shared when the book is: use set_book_sharing. First tell the user which file of which book it is and who will or won’t see it, and wait for their yes.',
      input: z.object({
        edition_id: uuid.describe('An edition_id from get_book'),
        to: z.enum(['share', 'keep', 'hide', 'show']),
        code: agreedCode,
      }),
      annotations: { ...REPLACES, idempotentHint: true },
      asksEveryTime: true,
    },
    async (a) => {
      const { book_id } = await seeEdition(ctx, a.edition_id);
      const book = await bookDetail(ctx, book_id);
      const e = book.editions.find((x) => x.id === a.edition_id);
      if (!e) throw notFound('Edition not found.');
      const can = editionSharing(book, e);
      if (can && UNDO[can] === a.to) return 'It’s like that already.';
      if (can !== a.to)
        throw badRequest(
          can
            ? `Who sees this file can only be changed with ${can}: ${e.yours ? 'the user added it to someone else’s book' : 'someone else added it to the user’s book'}.`
            : 'The user can’t change who sees this file by itself. It came with the book, or it isn’t theirs on a book that isn’t theirs.',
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
      const again = did.undo.how === 'opposite';
      return [
        did.operation === 'setEditionSharing' && did.hiddenBy !== undefined
          ? `${quoted(did.hiddenBy)} sees it now. Nobody else does until they show it.`
          : did.operation === 'setEditionHidden' && !did.hidden && did.seenBy === 'you'
            ? 'It isn’t hidden any more, but only the user sees it for now: they don’t share the book. When they do, everyone here sees it too.'
            : again
              ? EDITION_SHARING[a.to].done
              : 'Everyone here sees it now.',
        again
          ? `To undo it: set_edition_sharing with to: ${UNDO[a.to]}.`
          : 'It can’t be hidden by itself again.',
      ].join(' ');
    },
  );
}
