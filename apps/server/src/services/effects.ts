/**
 * What a person has to know and say yes to before an agent does it for them. The service that does the change works
 * out what it does, inside the transaction and with everything it names held, and asks here whether it may go on:
 *
 * - In the app the person does it themselves, and the app asked them. It goes on.
 * - With a token it goes on only with the mark of just these facts. Without it the answer is the facts and the mark.
 * - A preview always stops here, before anything changed, with the same answer.
 *
 * Nothing is kept between the two calls: the mark is worked out again. It counts for one change: once that was made
 * and taken back, by whomever, the question has another mark (`stateOfBooks` in books.ts has what moves on), and so it
 * does after a while. It fits only for the token, connection or signed-in device that got it, so what was said to one
 * agent is no yes for another. It can't prove that the person said yes, only that whoever asks was told what this does
 * now. The line for their Recent changes is saved together with the change, or neither is.
 */
import { createHmac } from 'node:crypto';
import {
  effectWords,
  type BookSummary,
  type Effects,
  type OfBooks,
  type PreviewResponse,
} from '@carrel/shared';
import type { PersonCtx } from './context.js';
import { isHere } from './people.js';
import { extendActivity, recordActivity } from './tokens.js';
import { forbidden, HttpError, unauthorized } from '../lib/http.js';
import { cleanNames } from '../lib/names.js';

export interface How {
  /** What the person agreed to, when it's sent along. Then it's always checked. */
  mark?: string | undefined;
  /** Only say what it would do */
  preview?: true;
  /** When it was agreed to together with others, that are done one by one */
  together?: Together;
}

/** One line for all of these in Recent changes, about those that are done. */
export interface Together {
  /** Those that are done and saved by now, when each says only its own. Whoever does them one by one keeps this. */
  done?: OfBooks[];
  /** The line, once there is one */
  line?: number;
}

/** Thrown out of the transaction of a preview, so that nothing after it runs (services/preview.ts catches it). */
export class Previewed extends Error {
  constructor(
    readonly answer: PreviewResponse,
    /** What the mark is made from */
    readonly about: unknown[],
  ) {
    super('Only a preview: nothing was changed.');
  }
}

/** Start the transaction of a change. A preview doesn't wait long for others: nobody should notice it. */
export async function begins(now: PersonCtx, how: How): Promise<void> {
  if (how.preview) await now.sql`set local lock_timeout = '2s'`;
}

/**
 * Keep whoever asks as they are until this is over: the person still has their account, and the token still works
 * and may change things, also when it's changed to read only just now. After the books and before all else (the order of
 * locks is at `lockBooks` in library.ts).
 */
export async function holdAsker(now: PersonCtx): Promise<void> {
  const { sql } = now;
  const { userId, by } = now.viewer;
  const [person] = await sql`
    select 1 from users u where u.id = ${userId}::uuid and ${isHere(now, 'u')} for share`;
  if (!person) throw unauthorized();
  if (by.kind !== 'token') return;
  const [token] = await sql<{ scope: string }[]>`
    select scope from access_tokens where id = ${by.token.tokenId}::uuid and user_id = ${userId}::uuid
    for share`;
  if (!token) throw unauthorized('This access token isn’t valid. It may have been revoked.');
  if (token.scope !== 'write') throw forbidden('This access token can only read.');
}

export interface Change {
  effects: Effects;
  /** Whether an agent has to ask first */
  ask: boolean;
  /** What the operation was given, in one form */
  input: unknown;
  /** More that makes it another question when it's different. Only what the person sees: it must not tell of the rest. */
  state: unknown;
}

/** Which token, connection or signed-in device asks. */
export function whoAsks({ viewer: { userId, by } }: PersonCtx): string[] {
  if (by.kind === 'token') return [userId, by.kind, by.token.tokenId];
  return [userId, by.kind, by.kind === 'app' ? by.session : by.task];
}

/** A yes counts for this long at least, and at most for twice as long. */
const YES_MS = 12 * 3_600_000;

/** The mark of a question. `at` is when it's asked; without it (null), it's the same however long it takes. */
export const markOf = (now: PersonCtx, about: unknown[], at: number | null = Date.now()): string =>
  createHmac('sha256', `carrel-agreed:${now.config.sessionSecret}`)
    .update(JSON.stringify([2, whoAsks(now), at && Math.floor(at / YES_MS), ...about]))
    .digest('hex')
    .slice(0, 12);

/** Whether a mark is for just this question, asked not too long ago. */
export const markFits = (now: PersonCtx, mark: string, about: unknown[]): boolean => {
  const at = Date.now();
  return mark === markOf(now, about, at) || mark === markOf(now, about, at - YES_MS);
};

/** Go on only when the person did this themselves, or agreed to just this. */
export function mustBeAgreed(now: PersonCtx, how: How, c: Change): void {
  const about = [c.input, c.effects, c.state];
  const answer: PreviewResponse = { ask: c.ask, mark: markOf(now, about), effects: c.effects };
  if (how.preview) throw new Previewed(answer, about);
  if (how.mark !== undefined) {
    if (markFits(now, how.mark, about)) return;
    throw new HttpError(
      409,
      'changed',
      'Nothing was changed: what was agreed to is something else, or it’s different by now. Tell the person what it does now, and send the new mark if they agree.',
      answer,
    );
  }
  const { by } = now.viewer;
  if (by.kind === 'app') return;
  if (by.kind === 'server')
    throw new Error(`${c.effects.operation} has to be asked about, so it can’t be done by itself.`);
  if (c.ask)
    throw new HttpError(
      409,
      'not_agreed',
      'Nothing was changed. Tell the person what this does, and send the mark in Carrel-Agreed if they agree.',
      answer,
    );
}

/**
 * The line in the person's Recent changes about what a token did: last in the same transaction. When it can't be
 * written, nothing was changed either. (What they do themselves isn't kept.) Of several that were agreed to together,
 * each adds itself to the line of the first, so it's right wherever they stop.
 */
export async function noteDone(
  now: PersonCtx,
  { tool, effects, bookId }: { tool: string; effects: Effects; bookId?: string },
  { together }: How = {},
): Promise<void> {
  const { by } = now.viewer;
  if (by.kind !== 'token') return;
  const said = effectWords(
    cleanNames(together?.done ? [...together.done, effects as OfBooks] : effects),
  );
  const told = { summary: said.done, details: said.which.join('\n') };
  if (together?.line && (await extendActivity(now, together.line, told))) return;
  const line = await recordActivity(now, by.token, { ...told, tool, bookId, client: by.client });
  if (together) together.line = line;
}

/** What a question calls a book */
export const namedBook = (b: Pick<BookSummary, 'id' | 'title' | 'authors'>) => ({
  id: b.id,
  title: b.title,
  authors: b.authors.map((a) => a.name),
});
