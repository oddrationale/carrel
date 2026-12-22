/** The owner's chats with the librarian, as the apps show them. */
import type {
  Chat,
  ChatApproval,
  ChatDetail,
  ChatMessage,
  ChatsQuery,
  ChatStep,
} from '@carrel/shared';
import type { Ctx } from '../context.js';
import { notFound } from '../../lib/http.js';
import { log } from '../../lib/log.js';
import { deleteThread } from './agent-service.js';
import { spoilerProtection } from './spoilers.js';

export interface ChatRow {
  id: string;
  user_id: string;
  book_id: string | null;
  book_title: string | null;
  title: string;
  approval: ChatApproval | null;
  running: boolean;
  created_at: Date;
  last_activity_at: Date;
}
export interface MessageRow {
  id: string;
  role: 'user' | 'librarian';
  text: string;
  steps: ChatStep[];
  status: ChatMessage['status'];
  error_code: string | null;
  created_at: Date;
}

/** What went wrong, in words for the owner. */
export const ERROR_TEXT: Record<string, string> = {
  bad_key: 'OpenRouter didn’t accept your key. Check it in Settings.',
  no_credit: 'Your OpenRouter account is out of credit, or the key has reached its limit.',
  rate_limited: 'The model is busy. Wait a moment, then try again.',
  model_unavailable: 'This model isn’t available. Choose another in Settings.',
  model_error: 'The model had a problem. Try again, or choose another in Settings.',
  too_long: 'This took too long, so it was stopped. Try asking for a smaller part.',
  unavailable: 'The librarian isn’t running on the server right now.',
  failed: 'Something went wrong while answering. Try again.',
};

const chatFrom = (r: ChatRow): Chat => ({
  id: r.id,
  title: r.title || 'New chat',
  ...(r.book_id && r.book_title ? { book: { id: r.book_id, title: r.book_title } } : {}),
  running: r.running,
  createdAt: r.created_at.toISOString(),
  lastActivityAt: r.last_activity_at.toISOString(),
});

export const messageFrom = (r: MessageRow): ChatMessage => ({
  id: r.id,
  role: r.role,
  text: r.text,
  steps: r.steps,
  status: r.status,
  ...(r.error_code
    ? { error: { code: r.error_code, message: ERROR_TEXT[r.error_code] ?? ERROR_TEXT.failed! } }
    : {}),
  createdAt: r.created_at.toISOString(),
});

const chatColumns = (ctx: Ctx) => ctx.sql`
  c.*, b.title as book_title,
  exists (select 1 from chat_messages m where m.chat_id = c.id and m.status = 'running') as running`;

const likeText = (q: string) => `%${q.replace(/[\\%_]/g, '\\$&')}%`;

/** Newest first. A chat without messages isn't listed. */
export async function listChats(ctx: Ctx, userId: string, query: ChatsQuery): Promise<Chat[]> {
  const q = query.q?.trim();
  const rows = await ctx.sql<ChatRow[]>`
    select ${chatColumns(ctx)} from chats c left join books b on b.id = c.book_id
    where c.user_id = ${userId}::uuid and b.deleted_at is null
      and exists (select 1 from chat_messages m where m.chat_id = c.id)
      ${query.bookId ? ctx.sql`and c.book_id = ${query.bookId}::uuid` : ctx.sql``}
      ${
        q
          ? ctx.sql`and (c.title ilike ${likeText(q)} or b.title ilike ${likeText(q)}
              or exists (select 1 from chat_messages m where m.chat_id = c.id and m.text ilike ${likeText(q)}))`
          : ctx.sql``
      }
    order by c.last_activity_at desc limit 200`;
  return rows.map(chatFrom);
}

export async function chatRow(ctx: Ctx, userId: string, id: string): Promise<ChatRow> {
  const [r] = await ctx.sql<ChatRow[]>`
    select ${chatColumns(ctx)} from chats c left join books b on b.id = c.book_id
    where c.id = ${id}::uuid and c.user_id = ${userId}::uuid and b.deleted_at is null`;
  if (!r) throw notFound('That chat wasn’t found.');
  return r;
}

export async function chatMessages(ctx: Ctx, id: string): Promise<ChatMessage[]> {
  const rows = await ctx.sql<MessageRow[]>`
    select * from chat_messages where chat_id = ${id}::uuid order by seq`;
  return rows.map(messageFrom);
}

export async function chatDetail(ctx: Ctx, userId: string, id: string): Promise<ChatDetail> {
  const r = await chatRow(ctx, userId, id);
  return {
    ...chatFrom(r),
    messages: await chatMessages(ctx, id),
    ...(r.approval ? { approval: r.approval } : {}),
    ...(r.book_id
      ? {
          spoilerProtection: (await spoilerProtection(ctx, [r.book_id])).get(r.book_id) ?? true,
        }
      : {}),
  };
}

export async function createChat(ctx: Ctx, userId: string, bookId?: string): Promise<ChatDetail> {
  if (bookId) {
    const [b] = await ctx.sql`
      select 1 from books where id = ${bookId}::uuid and deleted_at is null`;
    if (!b) throw notFound('Book not found.');
  }
  const [row] = await ctx.sql<{ id: string }[]>`
    insert into chats (user_id, book_id) values (${userId}::uuid, ${bookId ?? null}::uuid) returning id`;
  return chatDetail(ctx, userId, row!.id);
}

export async function renameChat(
  ctx: Ctx,
  userId: string,
  id: string,
  title: string,
): Promise<ChatDetail> {
  await chatRow(ctx, userId, id);
  await ctx.sql`update chats set title = ${title} where id = ${id}::uuid`;
  return chatDetail(ctx, userId, id);
}

export async function deleteChat(ctx: Ctx, userId: string, id: string): Promise<void> {
  await chatRow(ctx, userId, id);
  await ctx.sql`delete from chats where id = ${id}::uuid`;
  await deleteThread(ctx, id).catch((e) =>
    log.warn('could not remove the librarian’s copy of a chat', { chat: id, error: String(e) }),
  );
}
