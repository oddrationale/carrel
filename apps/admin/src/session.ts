/**
 * The admin CLI keeps one device session and reuses it, instead of signing in for every command (the
 * server allows 5 sign-ins a minute, and each sign-in adds a device session). The token is saved next
 * to the login in the config folder, readable only by the owner. `mise run admin -- logout` ends it.
 * On a server without passwords `sign-in` makes it, with a code from an email or from the server.
 */
import { chmodSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { AdminConfig } from './config.js';

export const SESSION_FILE = 'admin-session.json';

export interface SessionStore {
  load(): string | null;
  save(token: string): void;
  clear(): void;
}

interface Saved {
  url: string;
  email: string;
  token: string;
}

/** A session saved for another server or account is ignored. */
export function fileSessionStore(config: AdminConfig): SessionStore {
  const path = join(config.configDir, SESSION_FILE);
  return {
    load() {
      try {
        const s = JSON.parse(readFileSync(path, 'utf8')) as Partial<Saved>;
        return s.url === config.url && s.email === config.email && typeof s.token === 'string'
          ? s.token
          : null;
      } catch {
        return null;
      }
    },
    save(token) {
      const saved: Saved = { url: config.url, email: config.email, token };
      writeFileSync(path, `${JSON.stringify(saved)}\n`, { mode: 0o600 });
      chmodSync(path, 0o600);
    },
    clear() {
      rmSync(path, { force: true });
    },
  };
}

export function memorySessionStore(token: string | null = null): SessionStore & {
  token: string | null;
} {
  return {
    token,
    load() {
      return this.token;
    },
    save(t) {
      this.token = t;
    },
    clear() {
      this.token = null;
    },
  };
}
