import { later } from './later';

/**
 * Normalises what the user typed into a base URL: trims, adds https:// when no scheme is given
 * (http:// only for the emulator host / localhost), and drops trailing slashes and a pasted /api/v1.
 */
export function normalizeServerUrl(input: string): string | null {
  let s = input.trim();
  if (!s) return null;
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) {
    const local = /^(localhost|127\.0\.0\.1|10\.0\.2\.2)(:\d+)?(\/|$)/i.test(s);
    s = `${local ? 'http' : 'https'}://${s}`;
  }
  let u: URL;
  try {
    u = new URL(s);
  } catch {
    return null;
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
  if (!u.hostname) return null;
  let path = u.pathname.replace(/\/+$/, '');
  path = path.replace(/\/api(\/v1)?$/, '');
  return `${u.protocol}//${u.host}${path}`;
}

/** "https://carrel.example.org" -> "carrel.example.org" */
export function displayHost(baseUrl: string): string {
  try {
    const u = new URL(baseUrl);
    return u.host + (u.pathname === '/' ? '' : u.pathname);
  } catch {
    return baseUrl;
  }
}

/** fetch with a timeout, so an unreachable server fails in seconds rather than minutes. */
export function fetchWithTimeout(ms: number): typeof fetch {
  return (input, init) => {
    const ctrl = new AbortController();
    const inTime = later(() => ctrl.abort(), ms);
    const outer = init?.signal;
    if (outer?.aborted) ctrl.abort();
    outer?.addEventListener('abort', () => ctrl.abort());
    return globalThis.fetch(input, { ...init, signal: ctrl.signal }).finally(inTime);
  };
}

const quickly = fetchWithTimeout(15_000);
const slowly = fetchWithTimeout(120_000);

/**
 * fetch for whoever is signed in. A screenshot can take a while to go over a slow connection, which is when people
 * report problems, so a file that is sent whole gets two minutes.
 */
export const fetchSignedIn: typeof fetch = (input, init) =>
  (typeof input === 'string' && input.includes('/uploads?') ? slowly : quickly)(input, init);

/** Refuses a web page as an answer: the sign-in page of a hotel's or airplane's Wi-Fi, which isn't Carrel's. */
export function noWebPages(using: typeof fetch): typeof fetch {
  return async (input, init) => {
    const res = await using(input, init);
    if (/^text\/html/i.test(res.headers.get('Content-Type') ?? ''))
      throw new Error('This isn’t Carrel’s answer.');
    return res;
  };
}
