/**
 * What stands between Ask Carrel's computer and the audio service, for tests: LangSmith's proxy, which asks Carrel about
 * each request (services/paid-audio.ts) and has only one answer when that says no.
 */
import { randomUUID } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { AppCtx } from '../src/services/context.js';
import { checkRequest, type AudioWork } from '../src/services/paid-audio.js';

const MIB = 1024 * 1024;

export class PaidGate {
  readonly chat = randomUUID();
  /** How many of the next requests find Carrel down */
  down = 0;
  constructor(private ctx: AppCtx) {}

  /** The person said yes to this much. */
  async agree(work: AudioWork, usd: number) {
    const { sql } = this.ctx;
    await sql`
      insert into access_tokens (user_id, name, token_hash, hint, scope, own_agent)
      select id, 'Ask Carrel', 'x', '', 'write', true from users where role = 'owner'
      on conflict do nothing`;
    await sql`
      insert into audio_allowances (token_id, edition_id, work, mark, chat_id, opened_at, agreed)
      select t.id, e.id, ${work}, ${randomUUID()}, ${this.chat}::uuid, now(), ${Math.round(usd * 1e6)}
      from access_tokens t, (select id from editions limit 1) e where t.own_agent`;
  }

  async spent(): Promise<number> {
    const [a] = await this.ctx.sql`
      select coalesce(sum(spent), 0)::int as n from audio_allowances where chat_id = ${this.chat}::uuid`;
    return (a!.n as number) / 1e6;
  }

  /** Whether it goes on. If not, it has been answered. (Other agents use their own key, and nobody asks Carrel.) */
  async lets(req: IncomingMessage, body: Buffer, res: ServerResponse): Promise<boolean> {
    if (req.headers.authorization !== 'Bearer ask-carrel') return true;
    const request = {
      method: req.method,
      url: `https://openrouter.ai${req.url}`,
      headers: { ...req.headersDistinct, host: ['openrouter.ai'] },
      body_base64: body.subarray(0, MIB).toString('base64'),
      body_truncated: body.length > MIB,
    };
    const asked = JSON.stringify({ host: 'openrouter.ai', port: 443, request });
    const isDown = this.down > 0;
    if (isDown) this.down--;
    if (!isDown && (await checkRequest(this.ctx, this.chat, asked))) return true;
    res.writeHead(502, { 'content-type': 'text/plain' });
    res.end('callback resolution failed');
    return false;
  }
}
