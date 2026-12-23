/**
 * Whether a request that carries the session cookie was made by our own pages. A browser adds the
 * cookie to requests from other pages too when those are on a sister address (another app under the
 * same domain), so the cookie alone doesn't show that the reader meant it.
 *
 * Browsers say where a request comes from, and pages can't change that. Without either header it isn't
 * a browser. The Host header counts besides PUBLIC_URL: a server may have more than one address.
 */
export function fromOwnPages(
  headers: { get(name: string): string | null },
  config: { publicUrl: string; corsOrigins: string[] },
): boolean {
  const origin = headers.get('origin');
  if (origin && config.corsOrigins.includes(origin)) return true;
  // Only sent to https:// addresses and localhost.
  const site = headers.get('sec-fetch-site');
  if (site) return site === 'same-origin' || site === 'none';
  if (!origin) return true;
  try {
    const { host } = new URL(origin);
    return [
      headers.get('host'),
      // Some proxies put their own in Host.
      headers.get('x-forwarded-host')?.split(',')[0]?.trim(),
      new URL(config.publicUrl).host,
    ].includes(host);
  } catch {
    return false; // `null`: a page that hides where it's from
  }
}
