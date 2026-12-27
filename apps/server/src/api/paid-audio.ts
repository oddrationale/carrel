/**
 * LangSmith's proxy asks here before a request of Ask Carrel's computer goes to the audio service. The key comes with
 * the question, from the agent's own settings, and goes back only if the request may go out (services/paid-audio.ts).
 */
import type { Context } from 'hono';
import type { AppCtx } from '../services/context.js';
import type { AppEnv } from './common.js';
import { checkRequest, isOurProxy } from '../services/paid-audio.js';

export const paidAudio =
  (app: AppCtx) =>
  async (c: Context<AppEnv>): Promise<Response> => {
    const [chat, proof, key] = ['x-carrel-chat', 'x-carrel-proof', 'x-carrel-audio-key'].map((n) =>
      c.req.header(n),
    );
    c.header('Cache-Control', 'no-store');
    if (!isOurProxy(app, { chat, proof, key })) return c.json({ error: 'not_found' }, 404);
    if (!(await checkRequest(app, chat!, await c.req.text())))
      return c.json({ error: 'refused' }, 403);
    return c.json({ headers: { Authorization: `Bearer ${key}` } });
  };
