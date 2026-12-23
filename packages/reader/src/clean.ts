/**
 * What a book's documents may not do even before the server's content policy has its say: send the page
 * somewhere else (`<meta http-equiv="refresh">`), or open connections ahead of time (`<link rel="preconnect">`
 * and the like, which that policy can't stop). The policy is still what protects the reader; without this
 * the browser would show its "blocked" page in place of the chapter.
 */
import type { FoliateBook } from '../vendor/foliate-js/view.js';

const DOCUMENT = /^(application\/xhtml\+xml|text\/html|image\/svg\+xml)$/;
const AHEAD = /^(preconnect|dns-prefetch|prefetch|preload|modulepreload|prerender)$/i;

export function cleanDocument(source: string, type: string): string {
  if (!/http-equiv|\brel\s*=/i.test(source)) return source;
  const doc = new DOMParser().parseFromString(source, type as DOMParserSupportedType);
  let changed = false;
  for (const el of doc.querySelectorAll('meta, link')) {
    const attr = (name: string) => el.getAttribute(name)?.trim() ?? '';
    // The element stays, so that saved places, which count elements, still fit.
    if (attr('http-equiv').toLowerCase() === 'refresh') {
      el.removeAttribute('http-equiv');
      changed = true;
    }
    if (
      attr('rel')
        .split(/\s+/)
        .some((r) => AHEAD.test(r))
    ) {
      el.removeAttribute('rel');
      changed = true;
    }
  }
  return changed ? new XMLSerializer().serializeToString(doc) : source;
}

/** Clean every document of the book as it is loaded, whichever layout shows it. */
export function cleanBook(book: FoliateBook) {
  book.transformTarget?.addEventListener('data', (e) => {
    const { detail } = e as CustomEvent<{ data: unknown; type: string }>;
    if (!DOCUMENT.test(detail.type)) return;
    detail.data = Promise.resolve(detail.data).then(async (data) =>
      cleanDocument(data instanceof Blob ? await data.text() : String(data), detail.type),
    );
  });
}
