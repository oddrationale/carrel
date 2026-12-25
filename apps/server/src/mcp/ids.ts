/**
 * Ids in what agents send and get: short ones (services/short-ids.ts). A tool's handler has whole ids on both sides:
 * `withWholeIds` makes them of what was sent, before the handler has it, so a question and its code (agree.ts) are
 * always about the whole one. In an answer it writes `idOf`, and `withShortIds` shortens those as it goes out. Text of a
 * book or a note, and links, stay as they are.
 */
import type { PersonCtx } from '../services/context.js';
import { badRequest } from '../lib/http.js';
import { plain } from '../lib/names.js';
import { ID_KINDS, readId, shortIds, wholeIds, type IdKind } from '../services/short-ids.js';

/** What each argument that takes an id has the id of. 'whole': of work or an upload, which come and go. */
const TAKES: Record<string, IdKind | 'whole'> = {
  book_id: 'book',
  book_ids: 'book',
  from_book_ids: 'book',
  remove_book_ids: 'book',
  edition_id: 'edition',
  made_from_edition_id: 'edition',
  audiobook_edition_id: 'edition',
  ebook_edition_id: 'edition',
  author_id: 'author',
  shelf_id: 'shelf',
  card_id: 'card',
  item_id: 'note',
  job_id: 'whole',
  upload_id: 'whole',
  upload_ids: 'whole',
};
export type TakesIds = Partial<typeof TAKES>;
export const takesIdOf = (name: string) => TAKES[name];

/** The same arguments with whole ids, also of what is in lists. */
export async function withWholeIds<T>(ctx: PersonCtx, args: T, takes: TakesIds = {}): Promise<T> {
  if (Array.isArray(args)) {
    const all = [];
    for (const a of args) all.push(await withWholeIds(ctx, a, takes));
    return all as T;
  }
  if (!args || typeof args !== 'object') return args;
  const out: Record<string, unknown> = {};
  for (const [name, value] of Object.entries(args)) {
    if (!/_ids?$/.test(name) || value === undefined) {
      out[name] = await withWholeIds(ctx, value, takes);
      continue;
    }
    const kind = takes[name] ?? TAKES[name];
    // (test/short-ids.test.ts looks through the tools for one that isn't there. An agent can only get here with what
    // it calls an operation's argument: api-reads.)
    if (!kind) throw badRequest(`Unknown argument: ${plain(name, 60)}.`);
    const sent = [value].flat().map(String);
    const ids =
      kind === 'whole' ? sent.map((s) => readId(s, true)) : await wholeIds(ctx, kind, sent);
    out[name] = Array.isArray(value) ? ids : ids[0];
  }
  return out as T;
}

/** (No name has this character in it: `plain`.) */
const EDGE = '\u0001';
const WRITTEN = new RegExp(`${EDGE}(${ID_KINDS.join('|')}):([0-9a-f-]{36})${EDGE}`, 'g');

/** An id in an answer. It goes out short. */
export const idOf = (kind: IdKind, id: string): string => `${EDGE}${kind}:${id}${EDGE}`;

export async function withShortIds(ctx: PersonCtx, text: string): Promise<string> {
  const ids = new Map<IdKind, Set<string>>();
  for (const [, kind, id] of text.matchAll(WRITTEN)) {
    const some = ids.get(kind as IdKind) ?? new Set();
    ids.set(kind as IdKind, some.add(id!));
  }
  const short = new Map<string, string>();
  for (const [kind, some] of ids)
    for (const [id, s] of await shortIds(ctx, kind, [...some])) short.set(`${kind}:${id}`, s);
  return text.replace(WRITTEN, (_, kind: string, id: string) => short.get(`${kind}:${id}`)!);
}
