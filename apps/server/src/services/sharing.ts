/**
 * Sharing books, the files people add to them, and their summaries and notes, with everyone on this server.
 * Flashcards are never shared.
 *
 * Someone in the app does this, or a token with Full access, whose person has to agree first (effects.ts). Nothing else
 * leads here (test/access-declared.test.ts). Tools that would change who sees something in passing ask first too
 * (mcp/agree.ts).
 *
 * What others kept when a book is no longer shared isn't told to its owner: it would say who has something private.
 */
import type postgres from 'postgres';
import {
  NOTHING_TO_SHARE,
  type SetBookSharingEffects,
  type SetDerivedHiddenEffects,
  type SetDerivedSharingEffects,
  type SetEditionHiddenEffects,
  type SetEditionSharingEffects,
} from '@carrel/shared';
import type { PersonCtx } from './context.js';
import {
  audienceOfBook,
  audienceOfDerived,
  audienceOfEdition,
  changeBook,
  changeDerived,
  changeEdition,
  either,
  nothingToShare,
  seeEdition,
  sharedShelf,
  takesFromOthers,
} from './access.js';
import { coverFromShown } from './editions.js';
import { badRequest, conflict, HttpError } from '../lib/http.js';
import { publish, type Audience } from '../lib/events.js';
import { log } from '../lib/log.js';
import { inQuotes } from '../lib/names.js';
import {
  alongWithFile,
  bookDetail,
  filesForOthers,
  stateOfBooks,
  summariesByIds,
  whatIsHidden,
} from './books.js';
import { getDerived, itemsForOthers, seenItem, shareable, syncedWithAdded } from './derived.js';
import {
  begins,
  holdAsker,
  markOf,
  mustBeAgreed,
  namedBook,
  noteDone,
  type How,
  type Together,
} from './effects.js';
import { movingFiles, type FileMoves } from './file-moves.js';
import { keepOwn, type Kept } from './keep-own.js';
import { lockBookOf, lockBooks, writeBookJson } from './library.js';

const tell = (ctx: PersonCtx, reason: string, to: Audience, bookId?: string) =>
  void publish(ctx.sql, { type: 'library', data: { reason, ...(bookId ? { bookId } : {}) } }, to);

const offSharedShelves = (now: PersonCtx, id: string) => now.sql`
  delete from shelf_books sb using shelves s
  where s.id = sb.shelf_id and sb.book_id = ${id}::uuid and ${sharedShelf(now, 's')}`;

type SharedBook = SetBookSharingEffects['books'][number];
/** What a yes is about: what it does to each of the books, and how each is. */
interface Asked {
  effects: SetBookSharingEffects;
  state: Map<string, string>;
}

/** What sharing these books of the viewer's does, or stopping. They are held by now. */
async function whatSharingDoes(now: PersonCtx, ids: string[], shared: boolean): Promise<Asked> {
  // (No file in them is renamed, hidden or shown until this is over.)
  await now.sql`select 1 from editions where book_id = any(${ids}::uuid[]) order by id for update`;
  const books = await summariesByIds(now, ids);
  const state = await stateOfBooks(now, ids);
  const inside = shared ? await whatIsHidden(now, ids) : undefined;
  const synced = shared ? [] : await syncedWithAdded(now, ids);
  const named = ({ id, title }: { id: string; title: string }) => ({ id, title });
  // What others see of those that become shared, and which of them have nothing for others.
  const toShare = shared ? books.filter((b) => !b.shared).map((b) => b.id) : [];
  const files = await filesForOthers(now, toShare);
  const chosen = await itemsForOthers(now, toShare);
  const told: SharedBook[] = [];
  for (const b of books) {
    const newly = toShare.includes(b.id);
    const cannot = newly && (await nothingToShare(now, b.id));
    told.push({
      ...namedBook(b),
      already: !!b.shared === shared,
      hidden: (inside?.get(b.id) ?? []).filter((e) => e.hidden).map(named),
      readAlongs: synced.filter((e) => e.bookId === b.id).map(named),
      ...(newly
        ? {
            files: files.get(b.id) ?? [],
            // (Like a mark, it says nothing by itself, but it's the same for as long as nothing changed.)
            fingerprint: markOf(now, ['book', state.get(b.id)], null),
          }
        : {}),
      ...(chosen.has(b.id) ? { items: chosen.get(b.id)! } : {}),
      ...(cannot ? { cannot } : {}),
    });
  }
  return {
    effects: {
      operation: 'setBookSharing',
      shared,
      books: told.sort((a, b) => order(a).localeCompare(order(b), 'en')),
      undo: { how: 'opposite' },
    },
    state,
  };
}
const order = (b: { id: string; title: string }) => `${b.title}\n${b.id}`;

/** Why none of these can be shared: of several books, each with its own reason. */
const whyNone = (books: SharedBook[]) =>
  books.length === 1
    ? NOTHING_TO_SHARE[books[0]!.cannot!]
    : [
        'None of these books can be shared.',
        ...books.map(
          (b) =>
            `“${inQuotes(b.title)}” by ${inQuotes(b.authors.join(', ')) || 'Unknown author'}: ${NOTHING_TO_SHARE[b.cannot!]}`,
        ),
      ].join('\n');

/** Look at all of them together, before anything happens to any. It fails when the person has to agree first. */
const askAbout = (ctx: PersonCtx, ids: string[], shared: boolean, how: How): Promise<Asked> =>
  ctx.sql.begin(async (q) => {
    const now = { ...ctx, sql: q as unknown as postgres.Sql };
    await begins(now, how);
    await lockBooks(now.sql, ...ids);
    await holdAsker(now);
    for (const id of ids) await changeBook(now, id);
    const asked = await whatSharingDoes(now, ids, shared);
    const changes = asked.effects.books.filter((b) => !b.already);
    const ask = changes.length > 0;
    // (No use asking about what can't be done. Someone looking at it first is told why.)
    const none = ask && changes.every((b) => b.cannot);
    if (none && !how.preview) throw conflict(whyNone(changes), changes[0]!.cannot!);
    // (Again, there is nothing to agree to any more.)
    if (!ask && !how.preview) return asked;
    mustBeAgreed(now, how, {
      effects: asked.effects,
      ask,
      input: { bookIds: ids, shared },
      state: [...asked.state],
    });
    return asked;
  }) as Promise<Asked>;

/** What they agreed to about one of the books is something else by now. */
class ChangedSince extends HttpError {
  constructor() {
    super(409, 'changed', 'This book changed just now. Ask again about it, without a mark.');
  }
}

/** When it was asked about: it's still what they were told, now that nothing else can change it. */
async function stillAsAsked(now: PersonCtx, id: string, asked: Asked): Promise<SharedBook> {
  await holdAsker(now);
  const is = await whatSharingDoes(now, [id], asked.effects.shared);
  const of = (a: Asked) =>
    JSON.stringify([a.effects.books.find((b) => b.id === id), a.state.get(id)]);
  if (of(is) !== of(asked)) throw new ChangedSince();
  return is.effects.books[0]!;
}

/**
 * One of them, inside a transaction: who hears of it, who goes on with something, and what they agreed to. Null when
 * it's like that already.
 */
async function setOne(
  now: PersonCtx,
  moves: FileMoves,
  id: string,
  on: boolean,
  asked?: Asked,
): Promise<{ to: Audience; kept: Kept[]; what?: SharedBook | undefined } | null> {
  const { sql } = now;
  await changeBook(now, id);
  const [book] = (await lockBooks(sql, id)).values();
  // (Again, now that nothing else changes it until this is over.)
  await changeBook(now, id);
  if (!!book!.shared_at === on) return null;
  const what = asked && (await stillAsAsked(now, id, asked));
  if (on) {
    const nothing = await nothingToShare(now, id);
    if (nothing) throw conflict(NOTHING_TO_SHARE[nothing], nothing);
    // (It was on none, unless the version before 0019 stopped sharing it.)
    await offSharedShelves(now, id);
    await sql`update books set shared_at = now() where id = ${id}::uuid`;
    return { to: await audienceOfBook(now, id), kept: [], what };
  }
  const to = await audienceOfBook(now, id);
  await sql`update books set shared_at = null where id = ${id}::uuid`;
  // (Also those that whoever owns the book put it on. Sharing it again doesn't put it back.)
  await offSharedShelves(now, id);
  return { to, kept: await keepOwn(sql, moves, book!), what };
}

export interface Shared {
  /** Those that couldn't be done just now, and are as they were */
  failed: string[];
  /** Those that they were asked about, but someone else changed in the same way since */
  already: string[];
  /** What they were told about all of them, also about one that nobody sees any more. Only when it was asked about. */
  asked?: SetBookSharingEffects;
  /** What was done, for those that changed here. The same. */
  done?: SetBookSharingEffects;
  /** Who goes on with something in a book of their own */
  kept: Kept[];
}

/**
 * Let everyone on the server see books of the viewer's, or keep them to themselves again. Files that others add stay
 * theirs to share; when it stops, whoever added something goes on with that in a book of their own.
 *
 * When one of them isn't the viewer's, nothing happens to any. Otherwise they go one by one, so a book whose files
 * can't be moved just now doesn't hold up the others: the answer says which those are. An agent's person has to agree
 * to all of it first, and each is looked at again when it's done.
 */
export async function shareBooks(
  ctx: PersonCtx,
  bookIds: string[],
  on: boolean,
  how: How = {},
): Promise<Shared> {
  // (Always in the same order, so that the same books have the same mark.)
  const ids = [...new Set(bookIds)].sort();
  for (const id of ids) await changeBook(ctx, id);
  const themselves = ctx.viewer.by.kind === 'app' && how.mark === undefined && !how.preview;
  const asked = themselves ? undefined : await askAbout(ctx, ids, on, how);
  const done: SharedBook[] = [];
  const kept: Kept[] = [];
  const failed: string[] = [];
  const already: string[] = [];
  const together: Together = {};
  let to: Audience | undefined;
  let error: unknown;
  // (In the order in which they were told, which Recent changes keeps.)
  for (const id of asked ? asked.effects.books.map((b) => b.id) : ids)
    try {
      const one = await movingFiles(ctx, async (tx, moves) => {
        const now = { ...ctx, sql: tx };
        const did = await setOne(now, moves, id, on, asked);
        if (asked && did?.what) {
          const effects = { ...asked.effects, books: [...done, did.what] };
          await noteDone(now, { tool: 'set_book_sharing', effects, bookId: id }, { together });
        }
        return did;
      });
      if (!one) {
        if (asked?.effects.books.some((b) => b.id === id && !b.already)) already.push(id);
        continue;
      }
      if (one.what) done.push(one.what);
      to = to ? either(to, one.to) : one.to;
      kept.push(...one.kept);
      if (!on)
        for (const b of [id, ...one.kept.map((k) => k.bookId)])
          await writeBookJson(ctx, b).catch(() => {});
    } catch (e) {
      error = e;
      failed.push(id);
      log.warn('could not change who sees a book', { bookId: id, shared: on, error: String(e) });
    }
  if (to)
    tell(ctx, on ? 'book_shared' : 'book_unshared', to, ids.length === 1 ? ids[0] : undefined);
  if (failed.length === ids.length) {
    if (!(error instanceof ChangedSince)) {
      // (Of several that can't be shared, each is named with its own reason, also to an app that didn't look first.)
      if (on && !asked && ids.length > 1) await askAbout(ctx, ids, on, how);
      throw error;
    }
    // Nothing was done: they get to hear what it does now, with a mark for that, like when it had changed before. (No
    // mark is empty. It only comes back when there is nothing left to do.)
    await askAbout(ctx, ids, on, { mark: '' });
    failed.length = 0;
    already.push(...ids);
  }
  return {
    failed,
    already,
    kept,
    ...(asked ? { asked: asked.effects, done: { ...asked.effects, books: done } } : {}),
  };
}

/** The same for one book. */
export const shareBook = async (ctx: PersonCtx, id: string): Promise<void> => {
  await shareBooks(ctx, [id], true);
};
export const stopSharingBook = async (ctx: PersonCtx, id: string): Promise<Kept[]> =>
  (await shareBooks(ctx, [id], false)).kept;

type WhoSees =
  | SetEditionSharingEffects
  | SetEditionHiddenEffects
  | SetDerivedSharingEffects
  | SetDerivedHiddenEffects;

/**
 * A change of who sees an edition, or who reads a summary or notes (`item`), once nothing else can move it to another
 * book or do the same. An agent's person has to agree to it first. Whoever saw it before hears of it, and whoever does
 * now.
 */
function changeOf<E extends WhoSees>(c: {
  of: 'edition' | 'item';
  field: 'shared' | 'hidden';
  /** Fails when the viewer can't. It looks at the edition or item again, now that nobody else can change it. */
  effects: (now: PersonCtx, id: string, on: boolean, bookId: string) => Promise<E>;
  set: (tx: postgres.Sql, id: string, on: boolean) => Promise<unknown>;
  /** Once it's saved, or was so already */
  after?: (ctx: PersonCtx, id: string, on: boolean) => Promise<void>;
}) {
  const edition = c.of === 'edition';
  const audience = edition ? audienceOfEdition : audienceOfDerived;
  return async (ctx: PersonCtx, id: string, on: boolean, how: How = {}): Promise<E> => {
    const { bookId, to, effects } = (await ctx.sql.begin(async (q) => {
      const tx = q as unknown as postgres.Sql;
      const now = { ...ctx, sql: tx };
      await begins(now, how);
      const { id: bookId } = await lockBookOf(tx, async () =>
        edition ? (await seeEdition(now, id)).book_id : (await getDerived(now, id)).bookId,
      );
      await holdAsker(now);
      await (edition
        ? tx`select 1 from editions where book_id = ${bookId}::uuid order by id for update`
        : tx`select 1 from derived_items where id = ${id}::uuid for update`);
      const effects = await c.effects(now, id, on, bookId);
      // (Again, there is nothing to agree to any more.)
      if (effects.already && !how.preview) return { bookId, to: null, effects };
      mustBeAgreed(now, how, {
        effects,
        ask: !effects.already,
        input: { id, [c.field]: on },
        state: [...(await stateOfBooks(now, [bookId]))],
      });
      const before = await audience(now, id);
      await c.set(tx, id, on);
      const after = await audience(now, id);
      await noteDone(now, { tool: 'set_edition_sharing', effects, bookId });
      return { bookId, to: either(before, after), effects };
    })) as { bookId: string; to: Audience | null; effects: E };
    if (to) {
      await writeBookJson(ctx, bookId).catch(() => {});
      tell(ctx, edition ? 'edition_changed' : 'derived_changed', to, bookId);
    }
    await c.after?.(ctx, id, on);
    return effects;
  };
}

/** An edition in its book, and what a question calls them: with what others get along with it when it's `shown`. */
async function editionIn(now: PersonCtx, bookId: string, id: string, shown: boolean) {
  const book = await bookDetail(now, bookId);
  const e = book.editions.find((e) => e.id === id)!;
  const along = shown ? await alongWithFile(now, bookId, id) : {};
  return {
    book,
    e,
    names: { book: namedBook(book), edition: { id: e.id, title: e.title, ...along } },
  };
}

/** Let everyone who sees the book see a file the viewer added to it, or take that back. It doesn't undo hiding. */
export const shareEdition = changeOf<SetEditionSharingEffects>({
  of: 'edition',
  field: 'shared',
  effects: async (now, id, on, bookId) => {
    await seeEdition(now, id);
    // What came with a book goes with it: only a file that someone added is shared by itself.
    const [added] = await now.sql`
      select 1 from editions where id = ${id}::uuid and added_by is not null`;
    if (!added) throw badRequest('This file is shared when you share the book.');
    await changeEdition(now, id);
    const { book, e, names } = await editionIn(now, bookId, id, on);
    return {
      operation: 'setEditionSharing',
      ...names,
      shared: on,
      already: !!e.shared === on,
      ...(on && e.hiddenByOwner && book.sharedBy ? { hiddenBy: book.sharedBy.name } : {}),
      undo: { how: 'opposite' },
    };
  },
  set: (tx, id, on) => tx`
    update editions set shared_at = ${on ? tx`coalesce(shared_at, now())` : null} where id = ${id}::uuid`,
});

/**
 * Keep a file on the viewer's book from everyone but them, and whoever added it when that was someone else, or undo
 * that. Of their own files at least one that others can open stays, for as long as the book is shared.
 */
export const hideEdition = changeOf<SetEditionHiddenEffects>({
  of: 'edition',
  field: 'hidden',
  effects: async (now, id, on, bookId) => {
    await seeEdition(now, id);
    await changeBook(now, bookId);
    // A file that someone added can be hidden and shown, and one of the owner's own on a book they share. (One that
    // was hidden can be shown also when the book is no longer shared.)
    const [can] = await now.sql`
      select 1 from editions e join books b on b.id = e.book_id where e.id = ${id}::uuid
        and (e.added_by is not null or b.shared_at is not null or (${!on} and e.hidden_at is not null))`;
    if (!can) throw badRequest('This book is private. Share the book first.');
    // (Shown, it may be what others can't be left without: then it can't be hidden again.)
    const needed = await takesFromOthers(now, id, on ? 'hidden' : 'hidden_again');
    if (on && needed)
      throw conflict(
        'This is the only file that others can open. Stop sharing the book first, or share another file.',
        'last_shared',
      );
    const { book, e, names } = await editionIn(now, bookId, id, !on);
    const added = e.addedBy || e.yours;
    return {
      operation: 'setEditionHidden',
      ...names,
      hidden: on,
      already: !!e.hidden === on,
      seenBy: book.shared || book.sharedBy ? 'everyone' : 'you',
      ...(added ? {} : { yours: true }),
      // (A file of one's own can only be hidden while the book is shared, and not if others are then without it.)
      undo: { how: !on && (needed || (!added && !book.shared)) ? 'none' : 'opposite' },
    };
  },
  set: (tx, id, on) => tx`
    update editions set hidden_at = ${on ? tx`coalesce(hidden_at, now())` : null} where id = ${id}::uuid`,
  after: async (ctx, id, on) => {
    if (!on) await coverFromShown(ctx, id);
  },
});

/** Let everyone who sees the book read a summary or notes of the viewer's, or take that back. It doesn't undo hiding. */
export const shareDerived = changeOf<SetDerivedSharingEffects>({
  of: 'item',
  field: 'shared',
  effects: async (now, id, on, bookId) => {
    const item = await getDerived(now, id);
    const book = await bookDetail(now, bookId);
    if (!shareable(item.kind))
      throw badRequest('Transcripts and read-alongs are shared with their files.');
    await changeDerived(now, id);
    const onShared = !!(book.shared || book.sharedBy);
    if (on && !onShared) throw badRequest('This book is private. Share the book first.');
    return {
      operation: 'setDerivedSharing',
      book: namedBook(book),
      item: await seenItem(now, id),
      shared: on,
      already: !!item.shared === on,
      ...(on && item.hiddenByOwner && book.sharedBy ? { hiddenBy: book.sharedBy.name } : {}),
      // (On a book that isn't shared any more, it can't be shared again by itself.)
      undo: { how: !on && !onShared ? 'none' : 'opposite' },
    };
  },
  set: (tx, id, on) => tx`
    update derived_items set shared_at = ${on ? tx`coalesce(shared_at, now())` : null} where id = ${id}::uuid`,
});

/** Keep what someone else shared on the viewer's book from everyone but the two of them, or undo that. */
export const hideDerived = changeOf<SetDerivedHiddenEffects>({
  of: 'item',
  field: 'hidden',
  effects: async (now, id, on, bookId) => {
    const item = await getDerived(now, id);
    const book = await bookDetail(now, bookId);
    await changeBook(now, bookId);
    if (!item.by) throw badRequest('This is yours. Stop sharing it instead.');
    return {
      operation: 'setDerivedHidden',
      book: namedBook(book),
      item: await seenItem(now, id),
      madeBy: item.by.name,
      hidden: on,
      already: !!item.hidden === on,
      undo: { how: 'opposite' },
    };
  },
  set: (tx, id, on) => tx`
    update derived_items set hidden_at = ${on ? tx`coalesce(hidden_at, now())` : null} where id = ${id}::uuid`,
});
