import { useEffect, useRef, useState } from 'react';
import { CornerDownLeft, Search } from 'lucide-react';
import type { SearchHit } from '@carrel/reader';
import { isIOS } from '../lib/ios';
import { plural } from '../lib/format';
import type { Pal } from './reader-parts';
import { Spinner } from './ui';

/** The search in the open book, for both readers. */
export function BookSearch<Hit extends Omit<SearchHit, 'cfi'>>({
  pal,
  reader,
  onPick,
}: {
  pal: Pal;
  reader: {
    search(query: string, signal: AbortSignal): AsyncIterable<Hit>;
    /** False when the whole PDF was searched and there is no text in it. */
    readonly hasText?: boolean;
  } | null;
  onPick: (h: Hit) => void;
}) {
  const [q, setQ] = useState('');
  const [hits, setHits] = useState<Hit[]>([]);
  const [state, setState] = useState<'idle' | 'running' | 'done'>('idle');
  const stop = useRef(new AbortController());
  useEffect(() => () => stop.current.abort(), []);
  const run = async (query: string) => {
    stop.current.abort();
    const { signal } = (stop.current = new AbortController());
    setHits([]);
    if (!reader || query.trim().length < 2) {
      setState('idle');
      return;
    }
    setState('running');
    const acc: Hit[] = [];
    try {
      for await (const h of reader.search(query.trim(), signal)) {
        if (signal.aborted) return;
        acc.push(h);
        if (acc.length % 20 === 0 || acc.length < 20) setHits([...acc]);
        if (acc.length >= 500) break;
      }
    } catch {
      /* cancelled */
    }
    if (signal.aborted) return;
    setHits([...acc]);
    setState('done');
  };
  useEffect(() => {
    const t = window.setTimeout(() => void run(q), 300);
    return () => window.clearTimeout(t);
  }, [q]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div className="flex flex-col gap-2">
      <form
        className="px-4"
        onSubmit={(e) => {
          e.preventDefault();
          // Put the phone's keyboard away: it covers the results.
          if (isIOS) (document.activeElement as HTMLElement | null)?.blur();
          void run(q);
        }}
      >
        <div
          className="flex h-12 items-center gap-2 rounded-full px-4"
          style={{ background: `color-mix(in srgb, ${pal.ink} 7%, transparent)` }}
        >
          <Search size={18} style={{ color: pal.muted }} />
          <input
            className="min-w-0 flex-1 bg-transparent text-body outline-none"
            enterKeyHint="search"
            placeholder="Search in book"
            aria-label="Search in book"
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
          {state === 'running' ? (
            <Spinner className="!h-4 !w-4" label="Searching" />
          ) : q ? (
            <CornerDownLeft size={16} style={{ color: pal.muted }} />
          ) : null}
        </div>
      </form>
      <p className="px-5 text-caption" style={{ color: pal.muted }} aria-live="polite">
        {state === 'idle'
          ? 'Enter at least 2 letters.'
          : state === 'running'
            ? `Searching… ${hits.length ? plural(hits.length, 'result') : ''}`
            : hits.length
              ? plural(hits.length, 'result')
              : reader?.hasText === false
                ? 'This PDF has no text.'
                : `No results for “${q.trim()}”.`}
      </p>
      <ol>
        {hits.map((h, i) => (
          <li key={i}>
            {(i === 0 || hits[i - 1].chapterLabel !== h.chapterLabel) && (
              <p className="px-5 pt-3 pb-1 text-[13px] font-semibold" style={{ color: pal.muted }}>
                {h.chapterLabel}
              </p>
            )}
            <button
              type="button"
              className="block w-full px-5 py-2 text-left text-[15px] leading-[22px] hover:bg-[color-mix(in_srgb,currentColor_6%,transparent)]"
              onClick={() => onPick(h)}
            >
              {h.pre.trimStart()}
              <mark>{h.match}</mark>
              {h.post.trimEnd()}
            </button>
          </li>
        ))}
      </ol>
    </div>
  );
}
