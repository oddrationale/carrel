/** Where to go after signing in: a page of ours, or the library. An address can name any other place. */
export function ownPath(to: string | undefined, origin = location.origin): string {
  if (!to?.startsWith('/')) return '/';
  try {
    // As the browser reads it: `/\other.test` is another site, just like `//other.test`.
    const url = new URL(to, origin);
    if (url.origin !== origin || url.pathname.startsWith('//')) return '/';
    return url.pathname + url.search + url.hash;
  } catch {
    return '/';
  }
}
