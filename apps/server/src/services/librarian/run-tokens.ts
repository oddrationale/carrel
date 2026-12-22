/**
 * How the librarian signs in to Carrel's own MCP server: a token made for one reply, kept in memory
 * only. It ends with the reply or a restart, never shows among the owner's connections, and works
 * nowhere but at /mcp.
 */
import { randomBytes } from 'node:crypto';
import { hashToken } from '../../lib/auth.js';
import type { TokenIdentity } from '../tokens.js';

const PREFIX = 'crlrun_';
const live = new Map<string, { who: TokenIdentity; until: number }>();

export function startRunToken(who: TokenIdentity, ttlMs: number): { token: string; end(): void } {
  const token = PREFIX + randomBytes(32).toString('base64url');
  const hash = hashToken(token);
  live.set(hash, { who, until: Date.now() + ttlMs });
  return { token, end: () => void live.delete(hash) };
}

export function checkRunToken(token: string): TokenIdentity | null {
  if (!token.startsWith(PREFIX)) return null;
  const hash = hashToken(token);
  const t = live.get(hash);
  if (!t) return null;
  if (t.until > Date.now()) return t.who;
  live.delete(hash);
  return null;
}
