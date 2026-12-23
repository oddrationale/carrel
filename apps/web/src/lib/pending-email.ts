/**
 * A code that was asked for and hasn't come back. Kept while it can work, because phones reload a page after a
 * look at the mail app, and the code only works on the screen that asked for it.
 */
export interface PendingEmail {
  email: string;
  request: string;
  /** When it was asked for */
  at: number;
}
export type PendingFor = 'sign-in' | 'address';

const KEEP_MS = 15 * 60_000;
const key = (what: PendingFor) => `carrel.email.${what}`;

export function loadPending(what: PendingFor, now = Date.now()): PendingEmail | null {
  try {
    const p = JSON.parse(localStorage.getItem(key(what)) ?? 'null') as PendingEmail | null;
    if (typeof p?.request === 'string' && typeof p.email === 'string' && now - p.at < KEEP_MS)
      return p;
    localStorage.removeItem(key(what));
  } catch {
    // Storage may be off. Then it lasts as long as the page.
  }
  return null;
}

export function savePending(what: PendingFor, p: PendingEmail | null) {
  try {
    if (p) localStorage.setItem(key(what), JSON.stringify(p));
    else localStorage.removeItem(key(what));
  } catch {
    // As above.
  }
}
