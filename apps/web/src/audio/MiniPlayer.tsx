import { Link } from '@tanstack/react-router';
import { X } from 'lucide-react';
import { audio, chapterInfo, useAudio, usePlayButton, WAITING_FOR_CONNECTION } from './engine';
import { PlayMark } from './PlayMark';
import { Cover } from '../components/Cover';
import { Replay } from '../components/icons';
import { left } from '../lib/format';
import { useSkip } from './skips';

/** Persistent bar for the audiobook that's playing (or paused). Opens the full player. */
export function MiniPlayer() {
  const s = useAudio();
  const button = usePlayButton();
  const skipBack = useSkip('skipBack');
  if (!s.editionId || !s.book) return null;
  const info = chapterInfo(s);
  const frac = s.durationMs ? s.positionMs / s.durationMs : 0;
  const position = info.chapter
    ? `${info.chapter.title} · ${left(info.leftInChapterMs)} left`
    : `${left(info.leftInBookMs)} left`;
  const sub =
    s.error ?? (s.reconnecting ? WAITING_FOR_CONNECTION : button.loading ? 'Loading…' : position);
  return (
    <div className="fixed right-[calc(var(--ask-w)+var(--safe-right))] bottom-[var(--nav-h)] left-[var(--safe-left)] z-20 px-2 pb-2 lg:left-[calc(248px+var(--safe-left))] lg:px-10 lg:pb-[calc(16px+var(--safe-bottom))]">
      <div
        className="relative mx-auto flex h-[68px] max-w-[1120px] items-center gap-3 overflow-hidden rounded-[18px] border border-border bg-surface pr-1 pl-3 lg:h-[72px]"
        style={{ boxShadow: 'var(--shadow-sheet)' }}
        data-testid="mini-player"
      >
        <Link
          to="/listen/$editionId"
          params={{ editionId: s.editionId }}
          className="absolute inset-0 rounded-[18px] focus-visible:outline-offset-[-3px]"
          aria-label={`Open player: ${s.book.title}`}
        />
        <Cover
          book={s.book}
          variant="thumb"
          size="sm"
          className="pointer-events-none relative w-9 lg:w-10"
        />
        <div className="pointer-events-none relative min-w-0 flex-1">
          <p className="truncate text-body-strong">{s.book.title}</p>
          <p className="truncate text-caption text-text-muted">{sub}</p>
        </div>
        <button
          type="button"
          className="iconbtn relative"
          aria-label={`Back ${skipBack} seconds`}
          onClick={() => audio.back()}
        >
          <Replay seconds={skipBack} size={24} />
        </button>
        <button
          type="button"
          className="iconbtn relative"
          aria-label={button.on ? 'Pause' : 'Play'}
          aria-busy={button.loading}
          onClick={() => audio.toggle()}
          data-testid="mini-toggle"
        >
          <PlayMark size={26} />
        </button>
        {!button.on && (
          <button
            type="button"
            className="iconbtn iconbtn-sm relative hidden text-text-muted sm:inline-flex"
            aria-label="Close player"
            onClick={() => audio.close()}
          >
            <X size={20} />
          </button>
        )}
        <span className="pointer-events-none absolute inset-x-0 bottom-0 h-[3px] bg-track">
          <span className="block h-full bg-progress" style={{ width: `${frac * 100}%` }} />
        </span>
      </div>
    </div>
  );
}
