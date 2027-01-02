/** `search` and `clearSearch` of the standalone page, for both readers. */
import type { SearchHit } from './types.js';

type Hit = Omit<SearchHit, 'cfi'> & { cfi?: string };

/**
 * The first of what was found until now, and how many there are. `done: false`: it is still searching. `noText`: a PDF
 * without any text, such as a scan.
 */
export interface SearchResults {
  type: 'searchResults';
  query: string;
  hits: Hit[];
  total: number;
  done: boolean;
  noText?: true;
}

const MAX_HITS = 300;
const TELL_MS = 300;

export function searchCommands(
  reader: {
    search(query: string, signal: AbortSignal): AsyncIterable<Hit>;
    readonly hasText?: boolean;
    clearHighlights(): void;
  },
  post: (message: SearchResults) => void,
) {
  let stop = new AbortController();
  return {
    async search(query: string) {
      stop.abort();
      const { signal } = (stop = new AbortController());
      const hits: Hit[] = [];
      let total = 0;
      let soon: ReturnType<typeof setTimeout> | undefined;
      const tell = (done: boolean) => {
        clearTimeout(soon);
        soon = undefined;
        if (signal.aborted) return;
        const noText = done && !total && reader.hasText === false;
        post({ type: 'searchResults', query, hits, total, done, ...(noText && { noText }) });
      };
      try {
        for await (const hit of reader.search(query, signal)) {
          if (signal.aborted) return;
          total++;
          if (hits.length < MAX_HITS) hits.push(hit);
          soon ??= setTimeout(() => tell(false), TELL_MS);
        }
      } catch (err) {
        console.warn('[reader] search', err);
      }
      tell(true);
    },
    clear() {
      stop.abort();
      reader.clearHighlights();
    },
  };
}
