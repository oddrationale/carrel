import { KEYS, storage } from './storage';

/** An email to sign in with that was asked for. Kept while its code works, in case Android ends the app meanwhile. */
export interface PendingEmail {
  url: string;
  email: string;
  request: string;
  /** When it was asked for */
  at: number;
}
const KEEP_MS = 15 * 60_000;

export async function loadPendingEmail(url: string): Promise<PendingEmail | null> {
  const p = await storage.getJSON<PendingEmail>(KEYS.pendingEmail).catch(() => null);
  return p && p.url === url && Date.now() - p.at < KEEP_MS ? p : null;
}

/** (Without storage it lasts as long as the screen.) */
export const savePendingEmail = (p: PendingEmail | null): Promise<void> =>
  (p ? storage.setJSON(KEYS.pendingEmail, p) : storage.remove(KEYS.pendingEmail)).catch(() => {});
