/**
 * A cookie that says "this account has signed in here before", kept after signing out. When someone
 * keeps guessing an account's password, new browsers have to wait, but the ones its owner uses don't.
 * It opens nothing by itself: it's only read when signing in, where the password is still needed.
 */
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

const mac = (secret: string, body: string) =>
  createHmac('sha256', `carrel-known-browser:${secret}`).update(body).digest();

export function newBrowserKey(secret: string, userId: string): string {
  const id = randomBytes(16).toString('base64url');
  return `${id}.${mac(secret, `${id}.${userId}`).toString('base64url')}`;
}

/** The browser's id when this user signed in with it before, otherwise null. */
export function knownBrowser(secret: string, userId: string, key: string | undefined) {
  const [id, sig] = (key ?? '').split('.');
  if (!id || !sig) return null;
  const given = Buffer.from(sig, 'base64url');
  const want = mac(secret, `${id}.${userId}`);
  return given.length === want.length && timingSafeEqual(given, want) ? id : null;
}
