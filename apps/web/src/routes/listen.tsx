import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams, useRouter, useSearch } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import { earlierPlaces } from '@carrel/client';
import { readEdition } from '@carrel/shared';
import { BookOpen, ChevronDown, Ellipsis, List, Moon, ScrollText, X } from 'lucide-react';
import { api, errorMessage, qk } from '../lib/api';
import {
  audio,
  chapterInfo,
  useAudio,
  usePlayButton,
  WAITING_FOR_CONNECTION,
} from '../audio/engine';
import { PlayMark } from '../audio/PlayMark';
import { useSkip } from '../audio/skips';
import { ContentsTabs, useBookmarks } from '../components/Bookmarks';
import { Cover } from '../components/Cover';
import { Dialog } from '../components/Dialog';
import { MenuButton } from '../components/Menu';
import { Forward, Replay, SkipNext, SkipPrev } from '../components/icons';
import { Spinner } from '../components/ui';
import { useSnack } from '../components/Snackbar';
import { TranscriptDialog } from '../components/Transcript';
import { clock, left } from '../lib/format';

export const SPEEDS = [0.8, 1, 1.2, 1.5, 1.75, 2];
const SLEEPS: { label: string; value: 'off' | 'chapter' | number }[] = [
  { label: 'Off', value: 'off' },
  { label: '15 min', value: 15 },
  { label: '30 min', value: 30 },
  { label: '45 min', value: 45 },
  { label: '60 min', value: 60 },
  { label: 'End of chapter', value: 'chapter' },
];
export const speedLabel = (r: number) => `${r === 1 ? '1' : String(r)}×`;

export function ListenPage() {
  const { editionId } = useParams({ from: '/authed/listen/$editionId' });
  // ?at=<ms>: a link to a passage opens there, paused, and the saved place stays.
  const { at } = useSearch({ from: '/authed/listen/$editionId' });
  const a = useAudio();
  const button = usePlayButton();
  const skipBack = useSkip('skipBack');
  const skipForward = useSkip('skipForward');
  const router = useRouter();
  const navigate = useNavigate();
  const say = useSnack();
  const [error, setError] = useState<string | null>(null);
  const [sheet, setSheet] = useState<null | 'speed' | 'sleep' | 'chapters' | 'transcript'>(null);

  useEffect(() => {
    if (a.editionId !== editionId || at !== undefined) {
      audio
        .load(editionId, {
          autoplay: false,
          ...(at !== undefined ? { startMs: at, visit: true } : {}),
        })
        .catch((e) => setError(errorMessage(e, 'Can’t load this audiobook.')));
    }
  }, [editionId, at]); // eslint-disable-line react-hooks/exhaustive-deps

  const bookId = a.editionId === editionId ? a.book?.id : undefined;
  const book = useQuery({
    queryKey: qk.book(bookId ?? ''),
    queryFn: () => api.book(bookId!),
    enabled: !!bookId,
  });

  // (By the chapters as they are now: a bookmark moves when a chapter's audio is replaced.)
  const where = (ms: number) => {
    const ch = a.chapters[audio.chapterIndexAt(ms)];
    return [ch?.title ?? '', clock(ms - (ch?.startMs ?? 0))];
  };
  const marks = useBookmarks(editionId, (b) => where(b.locator.audioMs ?? 0));

  // Keyboard: Space play/pause, ←/→ skip, Shift+←/→ chapters.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (t instanceof HTMLInputElement && t.type !== 'range') return;
      if (t instanceof HTMLTextAreaElement || document.querySelector('[role="dialog"]')) return;
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key === ' ' && !t.closest('button, a')) {
        e.preventDefault();
        audio.toggle();
      } else if (e.key === 'ArrowLeft' && !(t instanceof HTMLInputElement)) {
        e.preventDefault();
        if (e.shiftKey) audio.prevChapter();
        else audio.back();
      } else if (e.key === 'ArrowRight' && !(t instanceof HTMLInputElement)) {
        e.preventDefault();
        if (e.shiftKey) audio.nextChapter();
        else audio.forward();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const close = () =>
    window.history.length > 1 ? router.history.back() : navigate({ to: '/', search: {} });

  if (error) {
    return (
      <div className="flex min-h-dvh flex-col items-center justify-center gap-4 p-6 text-center">
        <p className="text-title">Can’t load this audiobook</p>
        <p className="muted">{error}</p>
        <Link to="/" search={{}} className="btn btn-primary">
          Go to Library
        </Link>
      </div>
    );
  }
  if (a.editionId !== editionId || !a.book || !a.tracks.length) {
    return (
      <div className="flex min-h-dvh items-center justify-center text-text-muted">
        <Spinner label="Loading the audiobook" />
      </div>
    );
  }

  const info = chapterInfo(a);
  const ch = info.chapter;
  const chStart = ch?.startMs ?? 0;
  const chLen = ch ? ch.endMs - ch.startMs : a.durationMs;
  const ebook = book.data && readEdition(book.data);
  const jump = book.data?.jump && book.data.jump.to === 'audiobook' ? book.data.jump : undefined;
  // Read along with this audiobook's own sync data when it has some, else the book's read-along pair.
  const readAlongEbook =
    book.data?.readAlongs?.find((r) => r.audioEditionId === editionId)?.ebookEditionId ??
    book.data?.readAlong?.ebookEditionId;
  const hasTranscript = !!book.data?.editions.find((e) => e.id === editionId)?.hasTranscript;
  const tools = 3 + (readAlongEbook ? 1 : 0) + (hasTranscript ? 1 : 0);
  const sleepLabel =
    a.sleep.kind === 'time'
      ? `${Math.max(1, Math.round((a.sleep.endsAt - Date.now()) / 60000))} min`
      : a.sleep.kind === 'chapter'
        ? 'End of chapter'
        : 'Sleep';

  return (
    <div className="safe-x flex min-h-dvh flex-col bg-bg pb-[var(--safe-bottom)]">
      <header className="sticky top-0 z-10 flex h-[calc(64px+var(--safe-top))] items-center gap-1 bg-bg px-1 pt-[var(--safe-top)] sm:px-3">
        <button type="button" className="iconbtn" onClick={close} aria-label="Close player">
          <ChevronDown size={26} />
        </button>
        <Link
          to="/books/$bookId"
          params={{ bookId: a.book.id }}
          className="min-w-0 flex-1 truncate text-center text-caption text-text-muted hover:text-text"
        >
          {a.book.title}
        </Link>
        {marks.button({
          locator: { audioMs: Math.round(a.positionMs) },
          fraction: Math.min(1, a.positionMs / (a.durationMs || 1)),
          label: ch?.title ?? '',
        })}
        <MenuButton label="More" icon={<Ellipsis size={24} />}>
          {(closeMenu) => (
            <>
              <Link
                role="menuitem"
                to="/books/$bookId"
                params={{ bookId: a.book!.id }}
                onClick={closeMenu}
              >
                Go to book
              </Link>
              {ebook && (
                <Link
                  role="menuitem"
                  to="/read/$editionId"
                  params={{ editionId: ebook.id }}
                  onClick={closeMenu}
                >
                  <BookOpen size={20} strokeWidth={1.75} /> Read the ebook
                </Link>
              )}
              <button
                role="menuitem"
                type="button"
                onClick={() => {
                  closeMenu();
                  audio.close();
                  void navigate({ to: '/', search: {} });
                }}
              >
                <X size={20} strokeWidth={1.75} /> Stop and close player
              </button>
            </>
          )}
        </MenuButton>
      </header>

      <main className="player mx-auto grid w-full max-w-[980px] flex-1 items-center gap-8 px-6 pt-2 pb-10 md:grid-cols-[minmax(0,380px)_minmax(0,1fr)] md:gap-14 md:pt-6">
        <Cover
          book={a.book}
          hug
          className={`mx-auto md:w-full md:max-w-[380px] ${(a.book.coverAspect ?? 0) > 0.85 ? 'w-[min(80vw,320px)]' : 'w-[min(64vw,256px)]'}`}
        />
        <section
          className="flex w-full max-w-[520px] min-w-0 flex-col gap-5 justify-self-center md:justify-self-start"
          aria-label="Player"
        >
          <div>
            <h1 className="text-title md:text-display" data-testid="player-chapter">
              {ch?.title ?? a.book.title}
            </h1>
            <p className="mt-1 text-body text-text-muted">
              {/^(chapter|part|track)\s+\d+$/i.test(ch?.title ?? '')
                ? `${info.index + 1} of ${info.count} · ${a.book.title}`
                : `Chapter ${info.index + 1} of ${info.count}`}
            </p>
          </div>

          {jump && (
            <div className="tonal-card flex items-center gap-2 py-2 pr-2 pl-4">
              <p className="min-w-0 flex-1 text-caption">
                <span className="font-medium">You’re further in the ebook</span>
                <span className="text-text-muted"> · {jump.label}</span>
              </p>
              <button
                type="button"
                className="btn btn-sm btn-text"
                onClick={() => {
                  audio.seek(jump.locator.audioMs ?? 0);
                  say(`Jumped to ${jump.label}.`);
                }}
              >
                Jump there
              </button>
            </div>
          )}

          <Seek
            posMs={a.positionMs - chStart}
            lenMs={chLen}
            rate={a.rate}
            status={a.reconnecting ? WAITING_FOR_CONNECTION : button.loading ? 'Loading…' : ''}
            onSeek={(ms) => audio.seek(chStart + ms)}
          />

          <div className="flex items-center justify-between gap-1">
            <button
              type="button"
              className="iconbtn"
              onClick={() => audio.prevChapter()}
              aria-label="Previous chapter"
            >
              <SkipPrev size={26} />
            </button>
            <button
              type="button"
              className="iconbtn"
              onClick={() => audio.back()}
              aria-label={`Back ${skipBack} seconds`}
            >
              <Replay seconds={skipBack} size={30} />
            </button>
            <button
              type="button"
              className="playbtn h-[76px] w-[76px]"
              onClick={() => audio.toggle()}
              aria-label={button.on ? 'Pause' : 'Play'}
              aria-busy={button.loading}
              data-testid="player-toggle"
            >
              <PlayMark size={32} />
            </button>
            <button
              type="button"
              className="iconbtn"
              onClick={() => audio.forward()}
              aria-label={`Forward ${skipForward} seconds`}
            >
              <Forward seconds={skipForward} size={30} />
            </button>
            <button
              type="button"
              className="iconbtn"
              onClick={() => audio.nextChapter()}
              aria-label="Next chapter"
              disabled={info.index >= info.count - 1}
            >
              <SkipNext size={26} />
            </button>
          </div>

          <div
            className={`grid gap-2 ${tools === 5 ? 'grid-cols-5' : tools === 4 ? 'grid-cols-4' : 'grid-cols-3'}`}
          >
            <Tool
              label="Speed"
              onClick={() => setSheet('speed')}
              aria={`Playback speed, ${speedLabel(a.rate)}`}
            >
              <span className="text-[17px] leading-6 font-semibold tabular">
                {speedLabel(a.rate)}
              </span>
            </Tool>
            <Tool
              label={sleepLabel}
              onClick={() => setSheet('sleep')}
              aria={`Sleep timer, ${sleepLabel === 'Sleep' ? 'off' : sleepLabel}`}
              on={a.sleep.kind !== 'off'}
            >
              <Moon size={22} strokeWidth={1.75} />
            </Tool>
            <Tool label="Chapters" onClick={() => setSheet('chapters')} aria="Chapters">
              <List size={22} strokeWidth={1.75} />
            </Tool>
            {readAlongEbook && (
              <Tool
                label="Read along"
                aria="Read along in the ebook"
                onClick={() =>
                  void navigate({
                    to: '/read/$editionId',
                    params: { editionId: readAlongEbook },
                    search: { along: 1 },
                  })
                }
              >
                <BookOpen size={22} strokeWidth={1.75} />
              </Tool>
            )}
            {hasTranscript && (
              <Tool
                label="Transcript"
                aria="Show the transcript"
                onClick={() => setSheet('transcript')}
              >
                <ScrollText size={22} strokeWidth={1.75} />
              </Tool>
            )}
          </div>
          {a.error && (
            <p role="status" className="text-caption text-text-muted">
              {a.error}
            </p>
          )}
          <p className="text-caption text-text-muted">
            {left(info.leftInBookMs)} left in the book
            {a.rate !== 1 ? ` at ${speedLabel(a.rate)}` : ''}
          </p>
        </section>
      </main>

      <TranscriptDialog
        editionId={editionId}
        open={sheet === 'transcript'}
        onClose={() => setSheet(null)}
      />
      <ChoiceDialog
        open={sheet === 'speed'}
        title="Playback speed"
        options={SPEEDS.map((s) => ({ label: speedLabel(s), value: s }))}
        value={a.rate}
        onPick={(v) => {
          audio.setRate(v);
          setSheet(null);
        }}
        onClose={() => setSheet(null)}
      />
      <ChoiceDialog
        open={sheet === 'sleep'}
        title="Sleep timer"
        options={SLEEPS}
        value={
          a.sleep.kind === 'off' ? 'off' : a.sleep.kind === 'chapter' ? 'chapter' : a.sleep.minutes
        }
        onPick={(v) => {
          audio.setSleep(v);
          setSheet(null);
          if (v !== 'off')
            say(v === 'chapter' ? 'Stops at the end of this chapter.' : `Stops in ${v} minutes.`);
        }}
        onClose={() => setSheet(null)}
      />
      <Dialog
        open={sheet === 'chapters'}
        onClose={() => setSheet(null)}
        title={a.book.title}
        closeButton
        width={560}
      >
        <div className="-mx-6">
          <ContentsTabs
            marks={marks}
            history={earlierPlaces(a.jumps).map((ms) => ({ ms, parts: where(ms) }))}
            label="Chapters"
            onGo={(locator) => {
              audio.seek(locator.audioMs ?? 0);
              setSheet(null);
            }}
          >
            <ol>
              {a.chapters.map((c, i) => {
                const cur = i === info.index;
                return (
                  <li key={c.index}>
                    <button
                      type="button"
                      className="flex min-h-14 w-full items-center gap-4 px-6 py-2 text-left hover:bg-surface-2"
                      aria-current={cur ? 'true' : undefined}
                      onClick={() => {
                        audio.goToChapter(i);
                        setSheet(null);
                      }}
                    >
                      <span className="w-6 flex-none text-right text-caption text-text-muted tabular">
                        {i + 1}
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className={`block truncate ${cur ? 'font-medium text-primary' : ''}`}>
                          {c.title}
                        </span>
                        {cur && (
                          <span className="block text-caption text-primary">
                            {a.playing ? 'Playing' : 'Paused'} · {left(info.leftInChapterMs)} left
                          </span>
                        )}
                      </span>
                      <span className="text-time text-text-muted tabular">
                        {clock(c.endMs - c.startMs)}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ol>
          </ContentsTabs>
        </div>
      </Dialog>
      {marks.dialog}
    </div>
  );
}

function Tool({
  label,
  children,
  onClick,
  aria,
  on,
}: {
  label: string;
  children: React.ReactNode;
  onClick: () => void;
  aria: string;
  on?: boolean;
}) {
  return (
    <button
      type="button"
      className={`flex min-h-16 flex-col items-center justify-center gap-1 rounded-[12px] hover:bg-surface-2 ${on ? 'bg-tonal text-primary hover:bg-tonal' : ''}`}
      onClick={onClick}
      aria-label={aria}
    >
      {children}
      <span className="text-caption">{label}</span>
    </button>
  );
}

function Seek({
  posMs,
  lenMs,
  rate,
  status,
  onSeek,
}: {
  posMs: number;
  lenMs: number;
  rate: number;
  status: string;
  onSeek: (ms: number) => void;
}) {
  const [drag, setDrag] = useState<number | null>(null);
  const v = drag ?? Math.max(0, Math.min(lenMs, posMs));
  const p = lenMs ? (v / lenMs) * 100 : 0;
  const commit = () => {
    if (drag != null) onSeek(drag);
    setDrag(null);
  };
  return (
    <div>
      <input
        type="range"
        className="seek"
        min={0}
        max={Math.max(1, Math.round(lenMs / 1000))}
        step={1}
        value={Math.round(v / 1000)}
        style={{ '--p': `${p}%` } as React.CSSProperties}
        aria-label="Position in chapter"
        aria-valuetext={`${clock(v)} of ${clock(lenMs)}`}
        onChange={(e) => {
          const ms = Number(e.target.value) * 1000;
          setDrag(ms);
        }}
        onPointerUp={commit}
        // iOS takes the drag over from the pointer, and never focuses a slider.
        onTouchEnd={commit}
        onKeyUp={commit}
        onBlur={commit}
        data-testid="seek"
      />
      <div className="flex justify-between text-time-lg text-text-muted tabular">
        <span data-testid="pos">{clock(v)}</span>
        <span role="status" className="text-caption">
          {status}
        </span>
        <span>-{clock((lenMs - v) / rate)}</span>
      </div>
    </div>
  );
}

export function ChoiceDialog<T extends string | number>({
  open,
  title,
  options,
  value,
  onPick,
  onClose,
}: {
  open: boolean;
  title: string;
  options: { label: string; value: T }[];
  value: T;
  onPick: (v: T) => void;
  onClose: () => void;
}) {
  return (
    <Dialog open={open} onClose={onClose} title={title} closeButton width={400}>
      <div className="-mx-6 flex flex-col pb-2" role="radiogroup" aria-label={title}>
        {options.map((o) => {
          const on = o.value === value;
          return (
            <button
              key={String(o.value)}
              type="button"
              role="radio"
              aria-checked={on}
              className="flex min-h-14 items-center gap-4 px-6 text-left hover:bg-surface-2"
              onClick={() => onPick(o.value)}
              data-autofocus={on ? '' : undefined}
            >
              <span
                className={`flex h-5 w-5 flex-none items-center justify-center rounded-full ${on ? 'shadow-[inset_0_0_0_2px_var(--color-primary)]' : 'shadow-[inset_0_0_0_2px_var(--color-outline)]'}`}
              >
                {on && <span className="h-2.5 w-2.5 rounded-full bg-primary" />}
              </span>
              <span className="text-body">{o.label}</span>
            </button>
          );
        })}
      </div>
    </Dialog>
  );
}
