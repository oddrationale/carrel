/** What a change would do, by running it up to where it would start changing things (services/effects.ts). */
import type { PreviewRequest, PreviewResponse } from '@carrel/shared';
import type { PersonCtx } from './context.js';
import { removeEdition, removeReplacedAudio } from './editions.js';
import { Previewed, type How } from './effects.js';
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
};

export async function previewChange(ctx: PersonCtx, req: PreviewRequest): Promise<PreviewResponse> {
  try {
    await OPERATIONS[req.operation](ctx, req.input, { preview: true });
  } catch (e) {
    if (e instanceof Previewed) return e.answer;
    if ((e as { code?: string }).code === '55P03')
      throw conflict('This is being changed just now. Try again in a moment.', 'busy');
    throw e;
  }
  throw new Error(`The preview of ${req.operation} didn’t stop.`);
}
