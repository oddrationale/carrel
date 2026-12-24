/** Who sees the user's books and files. Agents ask first, in the words of the apps (sharing.ts in packages/shared). */
import { z } from 'zod';
import {
  EDITION_SHARING,
  editionSharing,
  SHARE_AT_ONCE,
  sharingWords,
  type BookSummary,
  type Edition,
  type EditionSharing,
} from '@carrel/shared';
import { changeBook, seeEdition } from '../services/access.js';
import { bookDetail, stateOfBooks, summariesByIds } from '../services/books.js';
import type { Check, PersonCtx } from '../services/context.js';
import { hideEdition, shareBooks, shareEdition } from '../services/sharing.js';
import { badRequest, notFound } from '../lib/http.js';
import {
  agreedCode,
  asAsked,
  byline,
  cleanTitles,
  mustAgree,
  named,
  readAlongLost,
  STAYS_WITH_THEM,
  staysHidden,
  which,
} from './agree.js';
import { noteChange, REPLACES, writeTool, type ToolEnv } from './env.js';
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
      const ids = [...new Set(a.book_ids)];
      const asked = await stateOfBooks(ctx, ids);
      for (const id of ids) await changeBook(ctx, id);
      const books = (await summariesByIds(ctx, ids)).filter((b) => !!b.shared !== a.shared);
      if (!books.length)
        return a.shared ? 'Everyone here sees that already.' : 'Only the user sees that already.';
      const words = sharingWords(cleanTitles(books), a.shared);
      mustAgree(env, 'set_book_sharing', a.code, {
        // (Also about those that need nothing now: they might, by the time of the yes.)
        about: [a.shared, ...asked],
        words: [
          words.title,
          ...which(books),
          ...words.text,
          ...(a.shared ? await staysHidden(ctx, books) : await readAlongLost(ctx, books)),
          STAYS_WITH_THEM,
        ],
      });
      const { failed } = await shareBooks(
        ctx,
        books.map((b) => b.id),
        a.shared,
        asAsked(asked),
      );
      const done = books.filter((b) => !failed.includes(b.id));
      await noteChange(
        env,
        'set_book_sharing',
        a.shared ? `Shared ${named(done)} with everyone here` : `Stopped sharing ${named(done)}`,
        done.length === 1 ? done[0]!.id : undefined,
        which(done),
      );
      return [
        sharingWords(cleanTitles(done), a.shared).done,
        ...(failed.length
          ? [
              'Not done, since they changed just now or can’t be done at the moment. Ask again about:',
              ...books
                .filter((b) => failed.includes(b.id))
                .map((b) => `${byline(b)}, book_id: ${b.id}`),
            ]
          : []),
      ].join('\n');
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
      const see = async (now: PersonCtx) => {
        const book = await bookDetail(now, book_id);
        const e = book.editions.find((x) => x.id === a.edition_id);
        if (!e) throw notFound('Edition not found.');
        return { book, e };
      };
      const { book, e } = await see(ctx);
      const can = editionSharing(book, e);
      if (can && UNDO[can] === a.to) return 'It’s like that already.';
      if (can !== a.to)
        throw badRequest(
          can
            ? `Who sees this file can only be changed with ${can}: ${e.yours ? 'the user added it to someone else’s book' : 'someone else added it to the user’s book'}.`
            : 'The user can’t change who sees this file by itself. It came with the book, or it isn’t theirs on a book that isn’t theirs.',
        );
      let then = { book, e };
      const check: Check = async (now) => {
        const about = [...(await stateOfBooks(now, [book_id]))];
        then = await see(now);
        mustAgree(env, 'set_edition_sharing', a.code, {
          about: [e.id, a.to, about],
          words: sharingEdition(then.book, then.e, a.to),
        });
      };
      if (a.to === 'share' || a.to === 'keep')
        await shareEdition(ctx, e.id, a.to === 'share', check);
      else await hideEdition(ctx, e.id, a.to === 'hide', check);
      const what = `the edition ${quoted(e.title)} of ${byline(book)}`;
      const did: Record<EditionSharing, string> = {
        share: `Shared ${what}`,
        keep: `Stopped sharing ${what}`,
        hide: `Hid ${what} from others`,
        show: seenNow(then.book)
          ? `Showed ${what} to everyone${partOfIt(e) ? '' : ' again'}`
          : `Stopped hiding ${what}: others see it when the book is shared`,
      };
      await noteChange(env, 'set_edition_sharing', did[a.to], book.id);
      return [
        a.to === 'share' && e.hiddenByOwner
          ? `${ownerOf(book)} sees it now. Nobody else does until they show it.`
          : a.to === 'show' && !seenNow(then.book)
            ? 'It isn’t hidden any more, but only the user sees it for now: they don’t share the book. When they do, everyone here sees it too.'
            : a.to === 'show' && partOfIt(e)
              ? 'Everyone here sees it now.'
              : EDITION_SHARING[a.to].done,
        partOfIt(e)
          ? 'It can’t be hidden by itself again.'
          : `To undo it: set_edition_sharing with to: ${UNDO[a.to]}.`,
      ].join(' ');
    },
  );
}

/** Whether what isn't hidden in it is seen by others at once. A file stays hidden when the book stops being shared. */
const seenNow = (book: BookSummary) => !!(book.shared || book.sharedBy);
const ownerOf = (book: BookSummary) =>
  book.sharedBy ? quoted(book.sharedBy.name) : 'The book’s owner';
/**
 * Hidden, and nobody else's: an agent of the user's added it before they were asked (`hiddenAtFirst` in access.ts), or
 * whoever did is gone. It's part of the book once they show it.
 */
const partOfIt = (e: Edition) => !!e.hidden && !e.addedBy;

/** What to tell the user before it. */
function sharingEdition(book: BookSummary, e: Edition, to: EditionSharing): string[] {
  const file = `${quoted(e.title)} in ${byline(book)}`;
  const use = 'can read, listen to and download it';
  if (to === 'keep')
    return [`Only you will see ${file}. You can share it again at any time.`, STAYS_WITH_THEM];
  if (to === 'hide')
    return [
      `Nobody will see ${file} but you and whoever added it. You can show it again at any time.`,
      STAYS_WITH_THEM,
    ];
  if (to === 'share')
    return e.hiddenByOwner
      ? [
          `${ownerOf(book)}, whose book it is, will see ${file} and ${use}. They hide it from everyone else, who will see it as soon as they show it.`,
          `You can stop at any time. ${STAYS_WITH_THEM}`,
        ]
      : [
          `Everyone who sees the book will see ${file}, and ${use}.`,
          `You can stop at any time. ${STAYS_WITH_THEM}`,
        ];
  return [
    seenNow(book)
      ? `Everyone who sees the book will see ${file}${partOfIt(e) ? '' : ' again'}, and ${use}.`
      : `Only you see ${byline(book)} now, so nothing changes for others yet. When you share the book, everyone here will see ${quoted(e.title)} too, and ${use}.`,
    partOfIt(e)
      ? `You can’t hide it by itself again: it becomes part of your book. After that you can only stop sharing the whole book, make the file a book of its own, or delete it. ${STAYS_WITH_THEM}`
      : `You can hide it again at any time. ${STAYS_WITH_THEM}`,
  ];
}
