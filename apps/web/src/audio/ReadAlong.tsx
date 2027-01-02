import { useCallback, useEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';
import { spanFrom } from '@carrel/client';
import type { ReaderHandle } from '@carrel/reader';
import type { AlignmentResponse, AlignmentSpan, BookDetail, ReadAlong } from '@carrel/shared';
import { api, errorMessage, qk, queryClient } from '../lib/api';
import { audio, chapterInfo, useAudio, usePlayButton } from './engine';
import { PlayMark } from './PlayMark';
import { useSkip } from './skips';
import { Replay } from '../components/icons';
import { Spinner } from '../components/ui';
import { left } from '../lib/format';
import { ChoiceDialog, SPEEDS, speedLabel } from '../routes/listen';

/** Index of the span playing at `ms`, or null in a gap / outside the synced part. */
export function spanIndexAt(spans: AlignmentSpan[], ms: number): number | null {
  let lo = 0;
  let hi = spans.length - 1;
  let found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (spans[mid].startMs <= ms) {
      found = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return found >= 0 && ms < spans[found].endMs ? found : null;
}

const bare = (h: string | undefined) =>
  decodeURIComponent((h ?? '').split('#')[0]).replace(/^\/+/, '');
/** The last span that starts at or before `ms`: where the audio is, also in a stretch that isn't synced. */
function lastSpanBefore(spans: AlignmentSpan[], ms: number): number | null {
  let found: number | null = null;
  for (let i = 0; i < spans.length && spans[i].startMs <= ms; i++) found = i;
  return found;
}

/** Server hrefs are zip paths ("epub/text/chapter-3.xhtml"); the reader's may be relative ("text/chapter-3.xhtml"). */
export function sameDoc(a: string | undefined, b: string | undefined): boolean {
  const x = bare(a);
  const y = bare(b);
  return !!x && !!y && (x === y || x.endsWith('/' + y) || y.endsWith('/' + x));
}

export type AlongState = {
  on: boolean;
  loading: boolean;
  /** The audio is inside a span (something is highlighted). */
  synced: boolean;
  /** When not synced: where the synced text starts, for the caption. */
  nextLabel: string | null;
  error: string | null;
};

/**
 * Read-along in the web reader: loads the alignment and the narrated audiobook, starts the audio where it was if
 * those words are on the page, else from the reading place (or keeps it where it is when coming from the player),
 * highlights the span being spoken and jumps the audio
 * when a paragraph is tapped.
 */
export function useReadAlong({
  reader,
  ready,
  readAlong,
  book,
  currentHref,
}: {
  reader: React.RefObject<ReaderHandle | null>;
  ready: boolean;
  readAlong: ReadAlong | null;
  book?: BookDetail;
  currentHref?: string;
}) {
  const a = useAudio();
  const [state, setState] = useState<AlongState>({
    on: false,
    loading: false,
    synced: false,
    nextLabel: null,
    error: null,
  });
  const spansRef = useRef<AlignmentSpan[]>([]);
  const lastIdx = useRef<number | null | undefined>(undefined);
  // Until the owner presses play or taps a paragraph, an unsynced reading place stays put (no jump to the synced part).
  const armed = useRef(false);
  const pendingStart = useRef<number | null>(null);

  const loadAlignment = useCallback(async () => {
    if (!readAlong) throw new Error('no read-along');
    const res = await queryClient.fetchQuery<AlignmentResponse>({
      queryKey: qk.alignment(readAlong.audioEditionId, readAlong.ebookEditionId),
      queryFn: () => api.alignment(readAlong.audioEditionId, readAlong.ebookEditionId),
      staleTime: 30 * 60_000,
    });
    return res;
  }, [readAlong]);

  const labelAt = (ms: number) => {
    const s = audio.getSnapshot();
    const ch = s.chapters[audio.chapterIndexAt(ms)];
    return ch?.title ?? null;
  };

  const start = useCallback(
    async (opts: { fromAudio?: boolean; at?: { cfi?: string; href?: string } } = {}) => {
      const r = reader.current;
      if (!r || !readAlong) return;
      setState((s) => ({ ...s, on: true, loading: true, error: null }));
      try {
        const [al] = await Promise.all([loadAlignment(), r.ready]);
        spansRef.current = al.spans;
        lastIdx.current = undefined;
        r.readAlong.setSpans(al.spans, al.granularity);
        if (audio.getSnapshot().editionId !== readAlong.audioEditionId) {
          await audio.load(readAlong.audioEditionId, { autoplay: false, book });
        }
        if (opts.fromAudio) {
          armed.current = true;
          const ms = audio.getSnapshot().positionMs;
          const synced = spanIndexAt(al.spans, ms) != null;
          // In a stretch that isn't synced, such as an introduction: turn to where the text goes on.
          const next = synced ? null : spanFrom(al.spans, ms);
          if (next != null) await r.readAlong.highlight(next);
          setState((s) => ({ ...s, loading: false, synced }));
          return;
        }
        if (!opts.at) {
          const ms = audio.getSnapshot().positionMs;
          const was = lastSpanBefore(al.spans, ms);
          if (was != null && r.readAlong.isOnScreen(was)) {
            armed.current = true;
            audio.play();
            const synced = spanIndexAt(al.spans, ms) != null;
            setState((s) => ({ ...s, loading: false, synced, nextLabel: null }));
            return;
          }
        }
        const idx = await r.readAlong.spanAt(opts.at);
        const here =
          idx != null && sameDoc(al.spans[idx].href, r.location?.locator.href ?? currentHref);
        if (here && idx != null) {
          armed.current = true;
          audio.seek(al.spans[idx].startMs);
          audio.play();
          setState((s) => ({ ...s, loading: false, synced: true, nextLabel: null }));
        } else {
          // The reading place isn't in the synced part: say so, and let play go to where it starts.
          armed.current = false;
          audio.pause();
          pendingStart.current = idx;
          void r.readAlong.highlight(null);
          setState((s) => ({
            ...s,
            loading: false,
            synced: false,
            nextLabel: idx != null ? labelAt(al.spans[idx].startMs) : null,
          }));
        }
      } catch (e) {
        r.readAlong.clear();
        setState({
          on: false,
          loading: false,
          synced: false,
          nextLabel: null,
          error: errorMessage(e, 'Can’t start read-along.'),
        });
      }
    },
    [reader, readAlong, loadAlignment, book, currentHref],
  );

  const stop = useCallback(() => {
    reader.current?.readAlong.clear();
    if (state.on) audio.pause();
    armed.current = false;
    pendingStart.current = null;
    lastIdx.current = undefined;
    setState({ on: false, loading: false, synced: false, nextLabel: null, error: null });
  }, [reader, state.on]);

  /** Play/pause from the bar. From an unsynced place, play starts the synced part. */
  const toggle = useCallback(() => {
    const now = audio.getSnapshot();
    if (now.playing || now.waiting) return audio.pause();
    if (!armed.current) {
      armed.current = true;
      const idx = pendingStart.current;
      pendingStart.current = null;
      if (idx != null && spansRef.current[idx]) audio.seek(spansRef.current[idx].startMs);
    }
    audio.play();
  }, []);

  /** A tap on a paragraph while reading along. */
  const seekToSpan = useCallback((i: number) => {
    const sp = spansRef.current[i];
    if (!sp) return;
    armed.current = true;
    pendingStart.current = null;
    audio.seek(sp.startMs);
    if (!audio.getSnapshot().playing) audio.play();
  }, []);

  // Follow the voice.
  const onThis =
    state.on && !state.loading && !!readAlong && a.editionId === readAlong.audioEditionId;
  useEffect(() => {
    if (!onThis || !ready) return;
    const r = reader.current;
    if (!r) return;
    const idx = armed.current ? spanIndexAt(spansRef.current, a.positionMs) : null;
    // Within a passage that runs over the page: turn when the voice gets there.
    if (idx != null && idx === lastIdx.current && a.playing)
      void r.readAlong.spokenAt(a.positionMs);
    if (idx === lastIdx.current) return;
    lastIdx.current = idx;
    void r.readAlong.highlight(idx);
    if (armed.current) {
      const synced = idx != null;
      let nextLabel: string | null = null;
      if (!synced) {
        const next = spansRef.current.findIndex((s) => s.startMs > a.positionMs);
        nextLabel = next >= 0 ? labelAt(spansRef.current[next].startMs) : null;
      }
      setState((s) =>
        s.synced === synced && s.nextLabel === nextLabel ? s : { ...s, synced, nextLabel },
      );
    }
  }, [onThis, ready, a.positionMs, a.playing, reader]);

  // Another audiobook took over the player (e.g. from the book page): read-along is over.
  useEffect(() => {
    if (
      state.on &&
      !state.loading &&
      readAlong &&
      a.editionId &&
      a.editionId !== readAlong.audioEditionId
    )
      stop();
  }, [a.editionId, state.on, state.loading, readAlong, stop]);

  useEffect(() => () => reader.current?.readAlong.clear(), [reader]);

  return { state, start, stop, toggle, seekToSpan };
}

type Pal = { bg: string; ink: string; muted: string; border: string; surface: string };

/** replay 30 · play/pause · "Reading along"/"Paused" + time left · speed chip · close */
export function ReadAlongBar({
  pal,
  state,
  onToggle,
  onOpen,
  onClose,
}: {
  pal: Pal;
  state: AlongState;
  onToggle: () => void;
  /** The words in the middle open the player. */
  onOpen: () => void;
  onClose: () => void;
}) {
  const a = useAudio();
  const skipBack = useSkip('skipBack');
  const button = usePlayButton();
  const [speed, setSpeed] = useState(false);
  const info = chapterInfo(a);
  const title = state.loading
    ? 'Starting read-along…'
    : !state.synced
      ? 'This part isn’t synced'
      : button.on
        ? 'Reading along'
        : 'Paused';
  const caption = state.loading
    ? ' '
    : !state.synced
      ? state.nextLabel
        ? `Play starts at ${state.nextLabel}`
        : 'Nothing after this is synced'
      : info.chapter
        ? `${left(info.leftInChapterMs)} left in chapter`
        : `${left(info.leftInBookMs)} left`;
  return (
    <section
      className="relative mx-2 mb-[max(8px,calc(var(--safe-bottom)-6px))] flex h-16 flex-none items-center gap-1 overflow-hidden rounded-[16px] pr-1 pl-2 sm:mx-auto sm:mb-[max(12px,calc(var(--safe-bottom)-6px))] sm:w-[min(640px,calc(100%-32px))]"
      style={{
        background: pal.surface,
        border: `1px solid ${pal.border}`,
        boxShadow: 'var(--shadow-sheet)',
        color: pal.ink,
      }}
      aria-label="Read-along"
      data-testid="read-along-bar"
    >
      {(state.synced || a.playing) && (
        <button
          type="button"
          className="iconbtn"
          style={{ color: pal.ink }}
          aria-label={`Back ${skipBack} seconds`}
          onClick={() => audio.back()}
          disabled={state.loading}
        >
          <Replay seconds={skipBack} size={26} />
        </button>
      )}
      <button
        type="button"
        className="playbtn h-12 w-12"
        aria-label={button.on ? 'Pause' : 'Play'}
        aria-busy={state.loading || button.loading}
        onClick={onToggle}
        disabled={state.loading}
        data-testid="along-toggle"
      >
        {state.loading ? <Spinner className="!h-5 !w-5" label="" /> : <PlayMark size={24} />}
      </button>
      <button
        type="button"
        className="flex h-full min-w-0 flex-1 flex-col justify-center pl-3 text-left"
        aria-live="polite"
        title="Open player"
        onClick={onOpen}
        data-testid="along-open"
      >
        <span className="truncate text-body-strong" data-testid="along-title">
          {title}
        </span>
        <span
          className="truncate text-caption"
          style={{ color: pal.muted }}
          data-testid="along-caption"
        >
          {caption}
        </span>
      </button>
      <button
        type="button"
        className="relative inline-flex h-9 min-w-[52px] flex-none items-center justify-center rounded-full px-3 text-[14px] font-semibold tabular after:absolute after:inset-x-0 after:-inset-y-2 after:content-['']"
        style={{ border: `1px solid ${pal.muted}`, color: pal.ink }}
        aria-label={`Playback speed ${speedLabel(a.rate)}`}
        onClick={() => setSpeed(true)}
      >
        {speedLabel(a.rate)}
      </button>
      <button
        type="button"
        className="iconbtn"
        style={{ color: pal.ink }}
        aria-label="Stop reading along"
        onClick={onClose}
        data-testid="along-close"
      >
        <X size={22} />
      </button>
      <span
        className="pointer-events-none absolute inset-x-0 bottom-0 h-[3px] bg-track"
        aria-hidden
      >
        <span
          className="block h-full bg-progress"
          style={{ width: `${info.chapterFraction * 100}%` }}
        />
      </span>
      <ChoiceDialog
        open={speed}
        title="Playback speed"
        options={SPEEDS.map((s) => ({ label: speedLabel(s), value: s }))}
        value={a.rate}
        onPick={(v) => {
          audio.setRate(v);
          setSpeed(false);
        }}
        onClose={() => setSpeed(false)}
      />
    </section>
  );
}
