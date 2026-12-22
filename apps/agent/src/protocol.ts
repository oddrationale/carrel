/**
 * What Carrel's server and the agent service say to each other. Internal: both ship in one image, so
 * this can change freely. The apps never see it; they talk to Carrel's chat API.
 */
import { createHmac } from 'node:crypto';
import { z } from 'zod';

/** Both sides derive the key from SESSION_SECRET, so there is nothing more to set up. */
export const serviceKey = (sessionSecret: string) =>
  createHmac('sha256', `carrel-agent-service:${sessionSecret}`).update('v1').digest('base64url');

export const RunRequest = z.object({
  threadId: z.string().uuid(),
  /** The user's message, or the answer to an approval the last run stopped for. */
  input: z.string().optional(),
  resume: z.object({ id: z.string(), approve: z.array(z.boolean()).min(1) }).optional(),
  model: z.string().min(1),
  provider: z.object({ baseUrl: z.string().url(), apiKey: z.string().min(1) }),
  /** Carrel's MCP server, with a token made for this run */
  carrel: z.object({ mcpUrl: z.string().url(), token: z.string().min(1) }),
  context: z.object({
    userId: z.string().uuid(),
    /** What the librarian is called (Carrel unless the owner renamed it) */
    librarianName: z.string(),
    today: z.string(),
    /** The book a chat is about; none in a chat about the whole library */
    book: z
      .object({
        id: z.string().uuid(),
        title: z.string(),
        authors: z.string(),
        /** e.g. "Their furthest place is 34%." */
        place: z.string(),
      })
      .optional(),
    /** Keep to what the user has read, unless they ask for more */
    hideSpoilers: z.boolean(),
  }),
});
export type RunRequest = z.infer<typeof RunRequest>;

export interface ApprovalAction {
  tool: string;
  /** e.g. "Correct a book's details" */
  title: string;
  /** What will change, in words: [["Title", "Moby-Dick"], …] */
  details: [string, string][];
}

export type RunErrorCode =
  | 'bad_key'
  | 'no_credit'
  | 'rate_limited'
  | 'model_unavailable'
  | 'model_error'
  | 'too_long'
  | 'failed';

export type AgentEvent =
  /** A piece of the reply. Pieces with one id belong to the same paragraph run. */
  | { type: 'text'; id: string; delta: string }
  /** Something the agent does: a tool call that started, finished or failed. */
  | { type: 'step'; id: string; tool: string; label: string; status: 'running' | 'done' | 'failed' }
  /** The run stops here until the user answers. */
  | { type: 'approval'; id: string; actions: ApprovalAction[] }
  | {
      type: 'usage';
      model: string;
      inputTokens: number;
      outputTokens: number;
      cachedTokens: number;
      /** As reported by the provider, when it does */
      costUsd?: number;
    }
  | { type: 'error'; code: RunErrorCode; message: string }
  | { type: 'done'; reason: 'finished' | 'approval' | 'error' | 'stopped' };
