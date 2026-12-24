/** What a change would do, by running it up to where it would start changing things (services/effects.ts). */
import type { PreviewRequest, PreviewResponse } from '@carrel/shared';
import type { PersonCtx } from './context.js';
import { previewItemChange } from './derived.js';
import { removeEdition, removeReplacedAudio } from './editions.js';
import { Previewed, type How } from './effects.js';
import { hideDerived, hideEdition, shareBooks, shareDerived, shareEdition } from './sharing.js';
import { deleteFromTrash, restoreBook, trashBook } from './trash.js';
import { conflict } from '../lib/http.js';

type InputOf<K extends PreviewRequest['operation']> = Extract<
  PreviewRequest,
  { operation: K }
>['input'];

/** Each of them gets to `mustBeAgreed` before it changes anything. */
const OPERATIONS: {
  [K in PreviewRequest['operation']]: (
    ctx: PersonCtx,
    input: InputOf<K>,
    how: How,
  ) => Promise<unknown>;
} = {
  deleteEdition: (ctx, { id }, how) => removeEdition(ctx, id, how),
  trashBook: (ctx, { id }, how) => trashBook(ctx, id, how),
  restoreBook: (ctx, { id }, how) => restoreBook(ctx, id, how),
  deleteTrashedBook: (ctx, { id }, how) => deleteFromTrash(ctx, id, how),
  deleteReplacedAudio: (ctx, { id }, how) => removeReplacedAudio(ctx, id, how),
  setBookSharing: (ctx, { bookIds, shared }, how) => shareBooks(ctx, bookIds, shared, how),
  setEditionSharing: (ctx, { id, shared }, how) => shareEdition(ctx, id, shared, how),
  setEditionHidden: (ctx, { id, hidden }, how) => hideEdition(ctx, id, hidden, how),
  setDerivedSharing: (ctx, { id, shared }, how) => shareDerived(ctx, id, shared, how),
  setDerivedHidden: (ctx, { id, hidden }, how) => hideDerived(ctx, id, hidden, how),
  addDerivedVersion: (ctx, { id, title }, how) =>
    previewItemChange(ctx, id, 'addDerivedVersion', how, title),
  updateDerivedItem: (ctx, { id, title }, how) =>
    previewItemChange(ctx, id, 'updateDerivedItem', how, title),
};

export const previewChange = async (
  ctx: PersonCtx,
  req: PreviewRequest,
): Promise<PreviewResponse> => (await previewed(ctx, req)).answer;

/** The same, with what the mark is made from: for a question about several changes together. */
export async function previewed(ctx: PersonCtx, req: PreviewRequest): Promise<Previewed> {
  try {
    // (Its own input, which the type of all of them together can't say.)
    const run = OPERATIONS[req.operation] as (
      ctx: PersonCtx,
      input: PreviewRequest['input'],
      how: How,
    ) => Promise<unknown>;
    await run(ctx, req.input, { preview: true });
  } catch (e) {
    if (e instanceof Previewed) return e;
    if ((e as { code?: string }).code === '55P03')
      throw conflict('This is being changed just now. Try again in a moment.', 'busy');
    throw e;
  }
  throw new Error(`The preview of ${req.operation} didn’t stop.`);
}
