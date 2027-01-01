import {
  spanFrom,
  type AlignmentResponse,
  type AlignmentSpan,
  type BookDetail,
} from '@carrel/client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';

import { player } from '@/audio';
import { playBook, useNowPlaying } from '@/audio/nowPlaying';
import { isSynced } from '@/lib/read-along';
import { useSession } from '@/session/SessionProvider';

/** Index of the span playing at `ms`, or null in an unsynced stretch. Spans are sorted and don't overlap. */
export function spanAtTime(spans: AlignmentSpan[], ms: number): number | null {
  let lo = 0;
  let hi = spans.length - 1;
  let found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (spans[mid]!.startMs <= ms) {
      found = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  if (found < 0) return null;
  return ms < spans[found]!.endMs ? found : null;
}

/** Player position between its ~500 ms status updates, so phrase highlights land on time. */
const clock = { pos: 0, at: 0, playing: false, rate: 1 };
player.subscribe((e) => {
  if (e.type !== 'state') return;
  clock.pos = e.state.positionMs;
  clock.at = Date.now();
  clock.playing = e.state.playing;
  clock.rate = e.state.rate || 1;
});
function positionNow() {
  // (Paused before this module was loaded, there was no status update to take it from.)
  if (!clock.playing) return player.getState().positionMs;
  return clock.pos + Math.min(1000, Date.now() - clock.at) * clock.rate;
}

/** The last span that starts at or before `ms`: where the audio is, also in a stretch that isn't synced. */
function lastSpanBefore(spans: AlignmentSpan[], ms: number): number | null {
  let found: number | null = null;
  for (let i = 0; i < spans.length && spans[i]!.startMs <= ms; i++) found = i;
  return found;
}

/** Where a reader selection starts. */
export interface ReaderPlace {
  cfi?: string;
  href?: string;
}

type Send = (cmd: Record<string, unknown>) => void;

/**
 * Read-along in the reader: the aligned (narrated) audiobook drives the reader's spoken highlight
 * (bridge: setSpans / highlight / clearReadAlong / spanAt / spanOnScreen in, readAlongSeek / spanAt /
 * spanOnScreen out), and a tap on a paragraph seeks the audio. The audiobook is the one loaded now if it belongs to this
 * book and is synced, else the book's read-along one. A PDF has none.
 */
export function useReadAlong({
  book,
  ebookEditionId,
  send,
  ready,
}: {
  book: BookDetail | undefined;
  ebookEditionId: string;
  send: Send;
  ready: boolean;
}) {
  const { client, phone } = useSession();
  const np = useNowPlaying();
  const loaded =
    book && np.book?.bookId === book.id && isSynced(book, np.book.editionId, ebookEditionId)
      ? np.book.editionId
      : undefined;
  const fallback =
    book?.readAlong && book.readAlong.ebookEditionId === ebookEditionId
      ? book.readAlong.audioEditionId
      : undefined;
  const pdf = book?.editions.find((e) => e.id === ebookEditionId)?.format === 'pdf';
  const audioEditionId = pdf ? undefined : (loaded ?? fallback);

  const [on, setOn] = useState(false);
  const [starting, setStarting] = useState(false);
  const [current, setCurrent] = useState<number | null>(null);
  const [granularity, setGranularity] = useState<AlignmentResponse['granularity'] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const spans = useRef<AlignmentSpan[]>([]);
  const activeEdition = useRef<string | null>(null);
  const lastSent = useRef<number | null | undefined>(undefined);
  const lastTold = useRef(0);
  const pending = useRef(new Map<number, (i: number | null) => void>());
  const seq = useRef(0);
  /** Finding where to start: the page stays put until that's known. */
  const placing = useRef(false);
  const seen = useRef(new Map<number, (on: boolean) => void>());
  const cache = useRef(new Map<string, AlignmentResponse>());

  const highlight = useCallback(
    (i: number | null) => {
      if (lastSent.current === i) return;
      lastSent.current = i;
      send({ type: 'highlight', spanIndex: i });
      setCurrent(i);
    },
    [send],
  );

  const askSpanAt = useCallback(
    (place?: ReaderPlace) =>
      new Promise<number | null>((resolve) => {
        const id = ++seq.current;
        pending.current.set(id, resolve);
        send({ type: 'spanAt', id, ...(place ? { locator: place } : {}) });
        setTimeout(() => {
          if (pending.current.delete(id)) resolve(null);
        }, 4000);
      }),
    [send],
  );

  /** Whether a span is on the page now. A reader that doesn't know the question counts as no. */
  const askOnScreen = useCallback(
    (spanIndex: number) =>
      new Promise<boolean>((resolve) => {
        const id = ++seq.current;
        seen.current.set(id, resolve);
        send({ type: 'spanOnScreen', spanIndex, id });
        setTimeout(() => {
          if (seen.current.delete(id)) resolve(false);
        }, 600);
      }),
    [send],
  );

  /** Where the audiobook is: the player if it's loaded, else the saved listening place. */
  const audioPlace = useCallback(
    async (audioId: string) => {
      if (np.book?.editionId === audioId && !player.getState().idle) return positionNow();
      // (On this phone it starts at the phone's place, see playBook.)
      const saved = phone.downloads.state(audioId)?.ready
        ? phone.lastPlace(audioId)
        : await phone.lookUpPlace(client, audioId).catch(() => null);
      return saved?.locator.audioMs ?? null;
    },
    [client, phone, np.book?.editionId],
  );

  /**
   * Where the audio starts. 'reading': where it was, if that is on the page now (so pausing and starting
   * again goes on from the same words), else at the top of the page. 'audio': the audio stays where it is
   * and the text goes there. A place: at those words.
   */
  const start = useCallback(
    async (from: 'reading' | 'audio' | ReaderPlace) => {
      if (!book || !audioEditionId || !ready) return;
      setStarting(true);
      setError(null);
      const wasOn = on;
      placing.current = true;
      try {
        let al = cache.current.get(audioEditionId);
        if (!al) {
          al = await client.alignment(audioEditionId, ebookEditionId);
          cache.current.set(audioEditionId, al);
        }
        spans.current = al.spans;
        activeEdition.current = audioEditionId;
        setGranularity(al.granularity);
        lastSent.current = undefined;
        send({ type: 'setSpans', spans: al.spans, granularity: al.granularity });
        setOn(true);
        const loaded = np.book?.editionId === audioEditionId && !player.getState().idle;
        if (from === 'audio') {
          const ms = await audioPlace(audioEditionId);
          if (!loaded)
            await playBook({ client, phone }, book, { editionId: audioEditionId, autoplay: true });
          // Also from a stretch that isn't synced, such as an introduction: the page shows what's next.
          highlight(spanFrom(al.spans, ms ?? 0));
        } else {
          let startAtMs: number | undefined;
          let i: number | null = null;
          if (from === 'reading') {
            const ms = await audioPlace(audioEditionId);
            const was = ms === null ? null : lastSpanBefore(al.spans, ms);
            if (ms !== null && was !== null && (await askOnScreen(was))) {
              startAtMs = loaded ? undefined : ms;
              i = spanAtTime(al.spans, ms);
            } else {
              i = await askSpanAt();
              if (i !== null) startAtMs = al.spans[i]!.startMs;
            }
          } else {
            i = await askSpanAt(from);
            if (i === null) throw new Error('This part is not in the audiobook.');
            startAtMs = al.spans[i]!.startMs;
          }
          await playBook({ client, phone }, book, {
            editionId: audioEditionId,
            startAtMs,
            autoplay: true,
          });
          if (i !== null) highlight(i);
        }
      } catch (e) {
        if (!wasOn) {
          send({ type: 'clearReadAlong' });
          setOn(false);
        }
        setError(e instanceof Error ? e.message : 'Can’t start read-along.');
      } finally {
        placing.current = false;
        setStarting(false);
      }
    },
    [
      on,
      book,
      audioEditionId,
      ready,
      client,
      phone,
      ebookEditionId,
      send,
      np.book?.editionId,
      audioPlace,
      askOnScreen,
      askSpanAt,
      highlight,
    ],
  );

  const stop = useCallback(() => {
    send({ type: 'clearReadAlong' });
    setOn(false);
    setCurrent(null);
    lastSent.current = undefined;
    player.pause();
  }, [send]);

  // "Stop and close" in the player ends reading along too.
  const nothingLoaded = !np.book;
  useEffect(() => {
    if (on && !starting && nothingLoaded) stop();
  }, [on, starting, nothingLoaded, stop]);

  /** Handle reader messages that belong to read-along; returns true when handled. */
  const onMessage = useCallback(
    (msg: { type: string; [k: string]: unknown }) => {
      if (msg.type === 'spanAt') {
        const id = Number(msg.id);
        const r = pending.current.get(id);
        if (r) {
          pending.current.delete(id);
          r(typeof msg.spanIndex === 'number' ? msg.spanIndex : null);
        }
        return true;
      }
      if (msg.type === 'spanOnScreen') {
        const id = Number(msg.id);
        const r = seen.current.get(id);
        if (r) {
          seen.current.delete(id);
          r(msg.onScreen === true);
        }
        return true;
      }
      if (msg.type === 'readAlongSeek') {
        const i = Number(msg.spanIndex);
        const sp = spans.current[i];
        if (on && sp) {
          void player.seekTo(sp.startMs).then(() => player.play());
          highlight(i);
        }
        return true;
      }
      return false;
    },
    [on, highlight],
  );

  // Follow the audio: a light timer, sending a highlight only when the span changes.
  const loadedEdition = np.book?.editionId;
  useEffect(() => {
    if (!on) return;
    let foreground = AppState.currentState === 'active';
    const sub = AppState.addEventListener('change', (s) => {
      foreground = s === 'active';
      if (foreground) lastSent.current = undefined;
    });
    const t = setInterval(() => {
      if (!foreground || placing.current) return;
      if (loadedEdition !== activeEdition.current || player.getState().idle) return highlight(null);
      const ms = positionNow();
      const i = spanAtTime(spans.current, ms);
      highlight(i);
      // Longer ones can go on over the page: say where the voice is, so the page turns with it.
      const s = i === null ? undefined : spans.current[i];
      if (s && s.endMs - s.startMs > 1500 && clock.playing && Date.now() - lastTold.current > 340) {
        lastTold.current = Date.now();
        send({ type: 'spokenAt', ms });
      }
    }, 120);
    return () => {
      clearInterval(t);
      sub.remove();
    };
  }, [on, loadedEdition, highlight, send]);

  return {
    /** The book has an aligned audiobook for this ebook. */
    available: !!audioEditionId,
    on,
    starting,
    error,
    granularity,
    /** The span being read, or null where the text isn't synced. */
    current,
    /** On and the narration is what's loaded in the player. */
    following: on && loadedEdition === activeEdition.current,
    start,
    stop,
    onMessage,
  };
}
