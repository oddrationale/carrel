import type postgres from 'postgres';
import type { Job, LibraryEvent } from '@carrel/shared';
import { log } from './log.js';

export const EVENTS_CHANNEL = 'carrel_events';

/** Who an event is for: these people, everyone here, or whoever runs the server. services/access.ts decides. */
export type Audience = { people: string[] } | { everyone: true } | { role: 'owner' };

export type LiveEvent = { type: 'job'; data: Job } | { type: 'library'; data: LibraryEvent };
type EventMessage = LiveEvent & { to?: Audience };

export async function publish(
  sql: postgres.Sql,
  msg: LiveEvent,
  to: Audience | Promise<Audience>,
): Promise<void> {
  try {
    await sql.notify(EVENTS_CHANNEL, JSON.stringify({ ...msg, to: await to }));
  } catch (e) {
    log.warn('failed to publish event', { error: String(e) });
  }
}

type Listener = (msg: LiveEvent) => void;

/** Fans out NOTIFY messages to in-process listeners (SSE connections). */
export class EventHub {
  private listeners = new Map<Listener, (to: Audience) => boolean>();
  private started = false;
  constructor(private sql: postgres.Sql) {}
  async start(): Promise<void> {
    if (this.started) return;
    this.started = true;
    await this.sql.listen(EVENTS_CHANNEL, (payload) => this.receive(payload));
  }
  private receive(payload: string) {
    let msg: EventMessage;
    try {
      msg = JSON.parse(payload) as EventMessage;
    } catch {
      return;
    }
    // A worker from before events had an audience doesn't say (during an update).
    const { to = { role: 'owner' }, ...event } = msg;
    for (const [l, hears] of this.listeners) {
      try {
        if (hears(to)) l(event as LiveEvent);
      } catch {
        /* ignore */
      }
    }
  }
  /** `hears` says which events this listener may have: `mayHear(ctx)` for a person's connection. */
  subscribe(hears: (to: Audience) => boolean, l: Listener): () => void {
    this.listeners.set(l, hears);
    return () => this.listeners.delete(l);
  }
  get size(): number {
    return this.listeners.size;
  }
}
