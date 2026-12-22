/**
 * Spoiler protection: whether the librarian keeps to what the owner has read in a book. The owner can
 * set it for each book; otherwise it goes by the kind of book. Stories are protected and so is
 * anything Carrel can't tell; clear non-fiction isn't.
 */
import type { Ctx } from '../context.js';

const STORY =
  /(?<!non[- ]?)\bfiction|\bnovels?\b|fantasy|myster(y|ies)|thriller|suspense|romance|fairy tale|\bdrama\b|\bplays\b|horror|short stories|adventure stor/i;
const FACT =
  /non-?\s?fiction|biograph|memoir|\bhistory\b|religio|theolog|christian|bible|spiritual|business|econom|self[- ]?help|personal (growth|development|finance)|productivity|psycholog|philosoph|\bscience\b|mathemat|technolog|computer|programming|engineering|cook|health|politic|reference|education|parenting|travel|essays/i;

export function protectsByKind(tags: string[]): boolean {
  if (tags.some((t) => STORY.test(t))) return true;
  return !tags.some((t) => FACT.test(t));
}

/** Of these books, whether each is protected. */
export async function spoilerProtection(ctx: Ctx, ids: string[]): Promise<Map<string, boolean>> {
  if (!ids.length) return new Map();
  const rows = await ctx.sql<{ id: string; tags: string[]; spoiler_protection: boolean | null }[]>`
    select id, tags, spoiler_protection from books where id = any(${ids}::uuid[])`;
  return new Map(rows.map((r) => [r.id, r.spoiler_protection ?? protectsByKind(r.tags ?? [])]));
}
