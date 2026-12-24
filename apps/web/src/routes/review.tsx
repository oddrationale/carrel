import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from '@tanstack/react-router';
import { BookOpen, Check, Pencil, Undo2, X } from 'lucide-react';
import type { Rating, ReviewDone, ReviewItem } from '@carrel/shared';
import { createCardAnswers, newAnswerId } from '@carrel/client';
import { api, clock, errorMessage, invalidateStudy, queryClient, qk } from '../lib/api';
import { reviewRoute } from '../router';
import { CardEditor } from '../components/CardEditor';
import { Spinner } from '../components/ui';
import { useSnack } from '../components/Snackbar';
import { plural } from '../lib/format';
import { places } from '../lib/places';
import { unsureAnswer } from '../lib/unsure-answer';

const GRADES: { rating: Rating; label: string; key: string }[] = [
  { rating: 'again', label: 'Again', key: '1' },
  { rating: 'hard', label: 'Hard', key: '2' },
  { rating: 'good', label: 'Good', key: '3' },
  { rating: 'easy', label: 'Easy', key: '4' },
];

export function ReviewPage() {
  const { deckId } = reviewRoute.useSearch();
  const navigate = useNavigate();
  const say = useSnack();
  const [item, setItem] = useState<ReviewItem | null>(null);
  const [remaining, setRemaining] = useState(0);
  const [done, setDone] = useState<ReviewDone | null>(null);
  const [phase, setPhase] = useState<'loading' | 'card' | 'done' | 'error'>('loading');
  const [revealed, setRevealed] = useState(false);
  const [reviewed, setReviewed] = useState(0);
  const [canUndo, setCanUndo] = useState(false);
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const lastBook = useRef<{ id: string; title: string } | null>(null);
  const shownAt = useRef(Date.now());
  const [answers] = useState(() =>
    createCardAnswers({
      client: api,
      clock,
      newId: newAnswerId,
      userId: places.person ?? '',
      store: unsureAnswer,
    }),
  );
  const answerRef = useRef<HTMLDivElement>(null);
  const questionRef = useRef<HTMLHeadingElement>(null);

  const show = useCallback((next: ReviewItem | null, rem: number) => {
    setItem(next);
    setRemaining(rem);
    setRevealed(false);
    shownAt.current = Date.now();
    if (next) {
      lastBook.current = { id: next.card.bookId, title: next.bookTitle ?? '' };
      setPhase('card');
    }
  }, []);

  /** If it fails, no card is left to answer: the one that was there can have its answer already. */
  const loadNext = useCallback(async () => {
    try {
      const r = await answers.next(deckId);
      setDone(r.done);
      show(r.item, r.remaining);
      if (!r.item) setPhase('done');
    } catch (e) {
      setItem(null);
      setError(errorMessage(e));
      setPhase('error');
    }
  }, [answers, deckId, show]);

  useEffect(() => void loadNext(), [loadNext]);

  useEffect(() => {
    if (phase === 'card')
      (revealed ? answerRef.current : questionRef.current)?.focus({ preventScroll: true });
  }, [phase, revealed, item?.card.id]);

  const grade = useCallback(
    async (rating: Rating) => {
      if (!item || busy) return;
      setBusy(true);
      try {
        const r = await answers.answer(item.card.id, rating, Date.now() - shownAt.current, deckId);
        setReviewed((n) => n + 1);
        setCanUndo(true);
        if (r.next) show(r.next, r.remaining);
        else await loadNext();
        void invalidateStudy();
        void queryClient.invalidateQueries({ queryKey: qk.book(item.card.bookId) });
      } catch (e) {
        say(errorMessage(e));
      } finally {
        setBusy(false);
      }
    },
    [item, busy, answers, deckId, show, loadNext, say],
  );

  const undo = useCallback(async () => {
    if (!canUndo || busy) return;
    setBusy(true);
    try {
      if (await answers.undo()) setReviewed((n) => Math.max(0, n - 1));
      setCanUndo(false);
      await loadNext();
      void invalidateStudy();
    } catch (e) {
      say(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }, [canUndo, busy, answers, loadNext, say]);

  const retry = async () => {
    setPhase('loading');
    await loadNext();
  };

  const exit = useCallback(() => {
    if (deckId) void navigate({ to: '/study/decks/$deckId', params: { deckId } });
    else void navigate({ to: '/study' });
  }, [deckId, navigate]);

  // Keyboard: Space / Enter show the answer, 1–4 grade, U undo, E edit, Esc leave.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (editing || e.ctrlKey || e.metaKey || e.altKey) return;
      const t = e.target as HTMLElement;
      if (t instanceof HTMLInputElement || t instanceof HTMLTextAreaElement) return;
      const k = e.key.toLowerCase();
      if (k === 'escape') return exit();
      if (k === 'u') return void undo();
      if (phase !== 'card') return;
      if ((k === ' ' || k === 'enter') && !revealed) {
        if (t.closest('button') && t.getAttribute('data-show') == null && k === 'enter') return;
        e.preventDefault();
        setRevealed(true);
        return;
      }
      if (k === 'e') return setEditing(true);
      if (revealed) {
        const g = GRADES.find((x) => x.key === k);
        if (g) {
          e.preventDefault();
          void grade(g.rating);
        } else if (k === ' ') {
          e.preventDefault();
          void grade('good');
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [phase, revealed, grade, undo, exit, editing]);

  const total = reviewed + remaining;
  const position = Math.min(total, reviewed + 1);

  return (
    <div className="safe-x flex min-h-dvh flex-col bg-bg pb-[var(--safe-bottom)]">
      <header className="flex h-[calc(64px+var(--safe-top))] flex-none items-center gap-1 px-1 pt-[var(--safe-top)] sm:px-3">
        <button type="button" className="iconbtn" onClick={exit} aria-label="Close review">
          <X size={24} />
        </button>
        <h1
          className="ml-2 min-w-0 flex-1 truncate text-bar-title"
          aria-live="polite"
          data-testid="review-title"
        >
          {phase === 'card' ? `Review · ${position} of ${total}` : 'Review'}
        </h1>
        {canUndo && (
          <button
            type="button"
            className="btn btn-sm btn-text"
            onClick={() => void undo()}
            disabled={busy}
            aria-keyshortcuts="U"
            data-testid="undo"
          >
            <Undo2 size={18} /> Undo
          </button>
        )}
        {phase === 'card' && (
          <button
            type="button"
            className="iconbtn"
            onClick={() => setEditing(true)}
            aria-label="Edit card"
            aria-keyshortcuts="E"
          >
            <Pencil size={20} />
          </button>
        )}
      </header>
      {phase === 'card' && (
        <div className="mx-auto h-1 w-full max-w-[720px] px-4">
          <div className="h-1 overflow-hidden rounded-full bg-track">
            <div
              className="h-full rounded-full bg-progress transition-[width] duration-300"
              style={{ width: `${total ? (reviewed / total) * 100 : 0}%` }}
            />
          </div>
        </div>
      )}

      <main className="mx-auto flex w-full max-w-[720px] flex-1 flex-col px-4 pt-4 pb-6">
        {phase === 'loading' && (
          <div className="flex flex-1 items-center justify-center text-text-muted">
            <Spinner />
          </div>
        )}
        {phase === 'error' && (
          <div className="flex flex-1 flex-col items-center justify-center gap-4 text-center">
            <p className="text-heading">Couldn’t load your cards</p>
            <p className="muted">{error}</p>
            <button type="button" className="btn btn-primary" onClick={() => void retry()}>
              Try again
            </button>
          </div>
        )}
        {phase === 'card' && item && (
          <>
            <article
              className="flex min-h-[320px] flex-1 flex-col gap-3 overflow-auto rounded-[18px] border border-border bg-surface p-6 sm:p-8"
              style={{ boxShadow: 'var(--shadow-sheet)' }}
              aria-label="Flashcard"
            >
              <p className="eyebrow">Question</p>
              <h2
                ref={questionRef}
                tabIndex={-1}
                className="text-[20px] leading-7 font-semibold outline-none sm:text-[24px] sm:leading-8"
                data-testid="review-question"
              >
                {item.card.question}
              </h2>
              {revealed && (
                <div
                  ref={answerRef}
                  tabIndex={-1}
                  className="mt-2 border-t border-border pt-5 outline-none"
                  aria-live="polite"
                >
                  <p className="eyebrow !text-primary">Answer</p>
                  <p
                    className="mt-2 text-[17px] leading-[26px] whitespace-pre-line sm:text-[19px] sm:leading-[30px]"
                    data-testid="review-answer"
                  >
                    {item.card.answer}
                  </p>
                </div>
              )}
              {(item.bookTitle || item.card.source) && (
                <p className="mt-auto flex items-center gap-1.5 pt-4 text-caption text-text-muted">
                  <BookOpen size={16} strokeWidth={1.75} />
                  {[item.bookTitle, item.card.source?.label].filter(Boolean).join(' · ')}
                </p>
              )}
            </article>
            <div className="mt-4 flex-none">
              {!revealed ? (
                <button
                  type="button"
                  className="flex min-h-[60px] w-full items-center justify-center rounded-[10px] bg-primary-fill text-[16px] font-semibold text-on-primary-fill hover:brightness-110"
                  onClick={() => setRevealed(true)}
                  aria-keyshortcuts="Space"
                  data-show
                  data-testid="show-answer"
                >
                  Show answer
                </button>
              ) : (
                <div
                  className="grid grid-cols-4 gap-2"
                  role="group"
                  aria-label="How well did you remember?"
                >
                  {GRADES.map((g) => (
                    <button
                      key={g.rating}
                      type="button"
                      className="flex min-h-[60px] flex-col items-center justify-center rounded-[10px] border border-outline bg-surface py-1 text-[15px] leading-5 font-semibold hover:bg-surface-2 disabled:opacity-60"
                      onClick={() => void grade(g.rating)}
                      disabled={busy}
                      aria-keyshortcuts={g.key}
                      data-testid={`grade-${g.rating}`}
                    >
                      {g.label}
                      <small className="text-[14px] leading-5 font-normal text-text-muted">
                        {item.intervals[g.rating]}
                      </small>
                    </button>
                  ))}
                </div>
              )}
              <p className="mt-3 hidden text-center text-[12px] leading-4 text-text-muted sm:block">
                {revealed
                  ? 'Keys: 1 Again · 2 Hard · 3 Good · 4 Easy · U Undo'
                  : 'Space shows the answer · E edits the card'}
              </p>
            </div>
          </>
        )}
        {phase === 'done' && (
          <Done done={done} reviewed={reviewed} book={lastBook.current} onDone={exit} />
        )}
      </main>

      {item && (
        <CardEditor
          open={editing}
          onClose={() => setEditing(false)}
          card={item.card}
          bookId={item.card.bookId}
          onSaved={(c) => {
            if (c.suspended) {
              void loadNext();
            } else setItem((it) => (it ? { ...it, card: c } : it));
          }}
          onDeleted={() => void loadNext()}
        />
      )}
    </div>
  );
}

function Done({
  done,
  reviewed,
  book,
  onDone,
}: {
  done: ReviewDone | null;
  reviewed: number;
  book: { id: string; title: string } | null;
  onDone: () => void;
}) {
  const total = done?.total ?? 0;
  const sessionHad = reviewed > 0 || total > 0;
  return (
    <div
      className="flex flex-1 flex-col items-center justify-center gap-3 pb-16 text-center"
      data-testid="review-done"
    >
      <div className="mb-3 flex h-20 w-20 items-center justify-center rounded-full bg-tonal text-primary">
        <Check size={36} strokeWidth={2} />
      </div>
      <h2 className="text-title">{reviewed > 0 ? 'Review complete' : 'All done for today'}</h2>
      {sessionHad && total > 0 && (
        <p className="text-body text-text-muted">
          You remembered {done!.firstTry} of {total} on the first try.
        </p>
      )}
      {!sessionHad && (
        <p className="text-body text-text-muted">
          Nothing is due right now. Cards come back here when it’s time.
        </p>
      )}
      {done && done.again > 0 && (
        <p className="text-caption text-text-muted" data-testid="again-line">
          {plural(done.again, 'card')} to try again in 10 minutes.
        </p>
      )}
      <div className="mt-5 flex w-full max-w-[360px] flex-col gap-2">
        <button type="button" className="btn btn-primary btn-block" onClick={onDone} autoFocus>
          Done
        </button>
        {book?.title && (
          <Link to="/books/$bookId" params={{ bookId: book.id }} className="btn btn-text btn-block">
            Keep reading {book.title}
          </Link>
        )}
      </div>
    </div>
  );
}
