/**
 * Before others get to see something: the server says what they would see (`POST /preview`), the person agrees to that,
 * and what is done carries that answer's mark. The same in the web app and the Android app.
 */
import {
  DerivedItemDetail,
  Edition,
  SHARE_AT_ONCE,
  ShareBooksResponse,
  type EditionSharing,
  type PreviewRequest,
  type PreviewResponse,
  type SetBookSharingEffects,
} from '@carrel/shared';
import { ApiError, type CarrelClient } from './index.js';

/** What the server says others would see of one book, if it were shared. */
export type SharingBook = SetBookSharingEffects['books'][number];

/**
 * How Carrel refuses to change who sees something. Something between the app and Carrel can answer with the same
 * numbers, and with JSON of its own.
 */
const REFUSALS: Readonly<Record<string, number>> = {
  bad_request: 400,
  invalid_request: 400,
  invalid_json: 400,
  unauthorized: 401,
  forbidden: 403,
  not_found: 404,
  server_too_old: 404,
  last_shared: 409,
  not_agreed: 409,
  changed: 409,
  conflict: 409,
  app_too_old: 426,
};
/** Whether Carrel itself refused it, so nothing was changed. After anything else it can have been done. */
export const wasRefused = (e: unknown): e is ApiError =>
  e instanceof ApiError && REFUSALS[e.code] === e.status;
/** Whether Carrel says that one of these isn't there for this person. */
export const isGone = (e: unknown): boolean =>
  wasRefused(e) && (e.code === 'not_found' || e.code === 'forbidden');

/** What came back isn't what Carrel answers, so it didn't come from there: the same as no answer. */
const notCarrel = () =>
  new ApiError(
    0,
    'network_error',
    'Your server didn’t answer. Check the connection, then try again.',
  );
/** The answer to sharing books, or to stopping. Fails when it isn't Carrel's. */
export function booksAnswer(answer: unknown, bookIds: readonly string[]): ShareBooksResponse {
  const { data } = ShareBooksResponse.safeParse(answer);
  if (!data?.failed.every((id) => bookIds.includes(id))) throw notCarrel();
  return data;
}

async function preview(client: Pick<CarrelClient, 'previewChange'>, bookIds: string[]) {
  const { mark, effects } = await client.previewChange({
    operation: 'setBookSharing',
    input: { bookIds, shared: true },
  });
  return { mark, books: effects.operation === 'setBookSharing' ? effects.books : [] };
}

/** What others would see of each of these books, by its id. Those that aren't there any more are left out. */
export async function lookAtSharing(
  client: Pick<CarrelClient, 'previewChange'>,
  bookIds: string[],
): Promise<Map<string, SharingBook>> {
  const found = new Map<string, SharingBook>();
  for (let i = 0; i < bookIds.length; i += SHARE_AT_ONCE) {
    const some = bookIds.slice(i, i + SHARE_AT_ONCE);
    let books: SharingBook[] = [];
    try {
      books = (await preview(client, some)).books;
    } catch (e) {
      if (!isGone(e)) throw e;
      // One of them is gone, and then nothing is said of any. One by one says which.
      for (const id of some)
        try {
          books.push(...(await preview(client, [id])).books);
        } catch (one) {
          if (!isGone(one)) throw one;
        }
    }
    for (const book of books) found.set(book.id, book);
  }
  return found;
}

/** From this level on, the server says which files of a book others will see. */
const LISTS_FILES = 23;
/** The same, or `null` from an older server that can't say: then an app asks without the list. */
export async function askWhatOthersWillSee(
  client: Pick<CarrelClient, 'previewChange' | 'serverLevel'>,
  bookIds: string[],
): Promise<Map<string, SharingBook> | null> {
  // (Not known before the first answer.)
  const tooOld = () => (client.serverLevel() ?? LISTS_FILES) < LISTS_FILES;
  if (tooOld()) return null;
  try {
    const found = await lookAtSharing(client, bookIds);
    return tooOld() ? null : found;
  } catch (e) {
    if (tooOld() || (e instanceof ApiError && e.code === 'server_too_old')) return null;
    throw e;
  }
}

class ChangedSince extends Error {}
export const changedSince = (e: unknown) =>
  e instanceof ChangedSince || (wasRefused(e) && e.code === 'changed');
export const CHANGED_SINCE =
  'It changed while you were looking, so nothing more was shared. Look again.';
export const LOOK_AGAIN = 'It changed since you first looked. Look again before you go on.';

/**
 * Whether two readings say the same of a book. Its fingerprint is another one when anything changed, also what the
 * list doesn't show, like a recording under the same name.
 */
export const sameAsSeen = (book: SharingBook, seen: SharingBook | undefined) =>
  JSON.stringify(book) === JSON.stringify(seen);

/**
 * Share these books, as long as they are still what was shown: the server is asked again, and its mark sent along, so
 * that nothing is shared that wasn't on screen.
 */
export async function shareAsShown(
  client: Pick<CarrelClient, 'previewChange' | 'shareBooks'>,
  bookIds: string[],
  shown: ReadonlyMap<string, SharingBook>,
  givenUp: () => boolean = () => false,
) {
  const now = await preview(client, bookIds);
  // (These were reported as left while the answer was on its way: nothing of theirs is written any more.)
  if (givenUp()) throw new Error('No answer came in time.');
  for (const book of now.books)
    // (One that is shared by now has nothing left to show.)
    if (!book.already && !sameAsSeen(book, shown.get(book.id)))
      throw new ChangedSince(CHANGED_SINCE);
  return booksAnswer(await client.shareBooks(bookIds, true, now.mark), bookIds);
}

/** One file of a book, or a summary or notes about it. */
export interface OneShared {
  type: 'file' | 'item';
  id: string;
}

/** The change that lets others see it, as `POST /preview` takes it. */
export const showingOne = ({ type, id }: OneShared, what: 'share' | 'show'): PreviewRequest =>
  type === 'file'
    ? what === 'share'
      ? { operation: 'setEditionSharing', input: { id, shared: true } }
      : { operation: 'setEditionHidden', input: { id, hidden: false } }
    : what === 'share'
      ? { operation: 'setDerivedSharing', input: { id, shared: true } }
      : { operation: 'setDerivedHidden', input: { id, hidden: false } };

/** The server level that says who will see one file, and one summary or notes. */
const SAYS_WHO_SEES = { file: 18, item: 24 } as const;
/** Whether the server knows sharing for it: summaries and notes are shared from level 24 on. */
export const canShareOne = (type: OneShared['type'], serverLevel: number | undefined): boolean =>
  type === 'file' || (serverLevel ?? 0) >= SAYS_WHO_SEES.item;

/** What it would do, or `null` from an older server that can't say: then an app asks in its own words. */
export async function askWhoWillSee(
  client: Pick<CarrelClient, 'previewChange' | 'serverLevel'>,
  one: OneShared,
  what: 'share' | 'show',
): Promise<PreviewResponse | null> {
  const level = client.serverLevel();
  if (level !== undefined && level < SAYS_WHO_SEES[one.type]) return null;
  try {
    return await client.previewChange(showingOne(one, what));
  } catch (e) {
    if (e instanceof ApiError && e.code === 'server_too_old') return null;
    throw e;
  }
}

/** Whether nobody else gets to see anything by it: then there is nothing to ask. */
export const nobodyElseSees = ({ effects }: PreviewResponse): boolean =>
  (effects.operation === 'setEditionHidden' && (effects.seenBy === 'you' || effects.already)) ||
  (effects.operation === 'setEditionSharing' && effects.already);

/** What of the answer says that it was done. (Newer servers can say more, or other things, in the rest.) */
const SAID = {
  file: Edition.pick({ id: true, shared: true, hidden: true, hiddenByOwner: true }),
  item: DerivedItemDetail.pick({ id: true, shared: true, hidden: true, hiddenByOwner: true }),
};

/**
 * Does it. `mark`: of the answer that was agreed to. Whoever shares or shows something has asked first. Fails unless
 * Carrel says that it is so now (`wasRefused` tells whether it may have been done all the same).
 */
export async function changeWhoSees(
  client: Pick<CarrelClient, 'shareEdition' | 'hideEdition' | 'shareDerived' | 'hideDerived'>,
  { type, id }: OneShared,
  what: EditionSharing,
  mark?: string,
): Promise<{ hiddenByOwner?: boolean | undefined }> {
  const own = what === 'share' || what === 'keep';
  const on = what === 'share' || what === 'hide';
  const answer: unknown = await (type === 'file'
    ? own
      ? client.shareEdition(id, on, mark)
      : client.hideEdition(id, on, mark)
    : own
      ? client.shareDerived(id, on, mark)
      : client.hideDerived(id, on, mark));
  const { data } = SAID[type].safeParse(answer);
  if (data?.id !== id || !!(own ? data.shared : data.hidden) !== on) throw notCarrel();
  return { hiddenByOwner: data.hiddenByOwner };
}

/** The refusal to take the only file that others can open out of a shared book. */
export const isLastShared = (e: unknown) => wasRefused(e) && e.code === 'last_shared';
export const LAST_SHARED =
  'This is the only file others can open in this book, so it can’t be hidden by itself. You can stop sharing the book instead.';
export const LAST_SHARED_LEAVES =
  'This is the only file others can open in this book, so it can’t leave the book by itself. You can stop sharing the book instead.';
