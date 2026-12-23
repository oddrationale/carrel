import type postgres from 'postgres';
import type { Job, LibraryEvent } from '@carrel/shared';
import { log } from './log.js';

export const EVENTS_CHANNEL = 'carrel_events';

/** Who an event is for: these people, or whoever runs the server. services/access.ts decides. */
export type Audience = { people: string[] } | { role: 'owner' };

export type EventMessage = { type: 'job'; data: Job } | { type: 'library'; data: LibraryEvent };

export async function publish(sql: postgres.Sql, msg: EventMessage): Promise<void> {
  try {
    await sql.notify(EVENTS_CHANNEL, JSON.stringify(msg));
  } catch (e) {
    log.warn('failed to publish event', { error: String(e) });
  }
}

type Listener = (msg: EventMessage) => void;

/** Fans out NOTIFY messages to in-process listeners (SSE connections). */
export class EventHub {
  private listeners = new Set<Listener>();
  private started = false;
  constructor(private sql: postgres.Sql) {}
  async start(): Promise<void> {
    if (this.started) return;
    this.started = true;
    await this.sql.listen(EVENTS_CHANNEL, (payload) => {
      let msg: EventMessage;
      try {
        msg = JSON.parse(payload) as EventMessage;
      } catch {
        return;
      }
      for (const l of this.listeners) {
        try {
          l(msg);
        } catch {
          /* ignore */
        }
      }
    });
  }
  subscribe(l: Listener): () => void {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  }
  get size(): number {
    return this.listeners.size;
  }
}
