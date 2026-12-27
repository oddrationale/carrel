/**
 * What takes a while to send or receive: live updates, files, an agent's stream, an upload. Who asks is checked
 * when it starts, so each is kept here with the session or connection it was started with, and cut off when
 * that ends. One query every few seconds finds out, whatever ended it: signing out, a new password, 90 days
 * without use, revoking, another process, or the person being gone.
 */
import { log } from '../lib/log.js';
import type { AppCtx } from './context.js';
import { canAsk } from './people.js';
import { unexpired } from './sign-in.js';

/** What a request came with: a session, or an access token or signed-in app (services/tokens.ts). */
export interface Credential {
  kind: 'session' | 'token';
  id: string;
}

type Bytes = ReadableStream<Uint8Array>;
const EVERY_MS = 5_000;

export class OpenStreams {
  private open = new Set<{ who: Credential; chat: boolean; cut: () => void }>();
  private timer: ReturnType<typeof setInterval> | undefined;

  constructor(private app: AppCtx) {}

  get size() {
    return this.open.size;
  }

  /** The same bytes, until `who` is gone. Then it fails, so the other side can tell it isn't complete. */
  hold(who: Credential, body: Bytes, chat = false): Bytes {
    const from = body.getReader();
    const done = () => void this.open.delete(entry);
    const entry = { who, chat, cut: () => {} };
    return new ReadableStream<Uint8Array>(
      {
        start: (to) => {
          entry.cut = () => {
            done();
            const why = new Error('The sign-in this was for has ended.');
            to.error(why);
            void from.cancel(why).catch(() => {});
          };
          this.open.add(entry);
          this.timer ??= setInterval(() => void this.check(), EVERY_MS).unref();
        },
        pull: async (to) => {
          try {
            const { done: end, value } = await from.read();
            if (!this.open.has(entry)) return;
            if (!end) return to.enqueue(value);
            done();
            to.close();
          } catch (e) {
            if (!this.open.has(entry)) return;
            done();
            to.error(e);
          }
        },
        cancel: (why) => {
          done();
          return from.cancel(why);
        },
      },
      { highWaterMark: 0 },
    );
  }

  /** Cut off everything whose session or connection is gone. */
  async check(): Promise<void> {
    if (!this.open.size) {
      clearInterval(this.timer);
      this.timer = undefined;
      return;
    }
    const now = [...this.open];
    const ids = (kind: Credential['kind']) => [
      ...new Set(now.filter((o) => o.who.kind === kind).map((o) => o.who.id)),
    ];
    try {
      const rows = await this.app.sql<{ id: string; allowed: boolean }[]>`
        select s.id, ${canAsk(this.app)} as allowed
        from sessions s join users u on u.id = s.user_id where s.id = any(${ids('session')}::uuid[]) and ${unexpired(this.app)}
        union all select id, false from access_tokens where id = any(${ids('token')}::uuid[])`;
      const there = new Map(rows.map((r) => [r.id, r.allowed]));
      for (const o of now) if (!there.has(o.who.id) || (o.chat && !there.get(o.who.id))) o.cut();
    } catch (e) {
      log.debug('could not check open streams', { error: String(e) });
    }
  }
}
