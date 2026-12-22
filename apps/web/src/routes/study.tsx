import { useMemo, useState } from 'react';
import { Link } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import { ChevronRight, Layers } from 'lucide-react';
import { hasRetention, type DeckSummary, type StudyStats } from '@carrel/shared';
import { api, errorMessage, qk } from '../lib/api';
import { Cover } from '../components/Cover';
import { EmptyState, PageLoading } from '../components/ui';
import { LibrarianButton } from '../librarian/context';
import { nextDueCaption, plural } from '../lib/format';

export function StudyPage() {
  const summary = useQuery({ queryKey: qk.studySummary, queryFn: api.studySummary });
  const decks = useQuery({ queryKey: qk.decks, queryFn: api.decks });
  const stats = useQuery({ queryKey: qk.studyStats, queryFn: api.studyStats });

  if (summary.isPending || decks.isPending) return <PageLoading />;
  if (summary.isError)
    return <EmptyState title="Study couldn’t be loaded">{errorMessage(summary.error)}</EmptyState>;

  const s = summary.data;
  const items = decks.data?.items ?? [];
  const totalCards = items.reduce((n, d) => n + d.total, 0);
  const from =
    s.fromBooks.length === 1
      ? `all from ${s.fromBooks[0]}`
      : s.fromBooks.length > 1
        ? `from ${plural(s.fromBooks.length, 'book')}`
        : '';

  return (
    <div className="flex flex-col gap-8">
      <div className="flex items-center justify-between">
        <h1 className="text-display">Study</h1>
        <LibrarianButton />
      </div>
      <div className="grid gap-10 lg:grid-cols-[minmax(0,1fr)_380px] xl:grid-cols-[minmax(0,1fr)_420px]">
        <div className="@container flex min-w-0 flex-col gap-8">
          {s.due > 0 ? (
            <section
              className="tonal-card flex flex-col gap-5 p-6 @min-[440px]:flex-row @min-[440px]:items-center"
              data-testid="study-summary"
            >
              <div className="min-w-0 flex-1">
                <h2 className="text-title">{plural(s.due, 'card')} due</h2>
                <p className="mt-1 text-caption text-text-muted">
                  About {plural(Math.max(1, s.minutes), 'minute')}
                  {from ? ` · ${from}` : ''}
                </p>
              </div>
              <Link
                to="/study/review"
                search={{}}
                className="btn btn-primary @min-[440px]:min-w-[180px]"
                data-testid="start-review"
              >
                Start review
              </Link>
            </section>
          ) : items.length > 0 ? (
            <section className="tonal-card p-6" data-testid="study-summary">
              <h2 className="text-title">Caught up for now</h2>
              <p className="mt-1 text-caption text-text-muted">
                {s.soon
                  ? `${plural(s.soon.count, `${s.soon.bookTitle} card`)} come${s.soon.count === 1 ? 's' : ''} back in ${s.soon.inLabel}.`
                  : 'Nothing is due. New cards show up here when they are.'}
              </p>
            </section>
          ) : (
            <section className="tonal-card p-6" data-testid="study-summary">
              <h2 className="text-title">No flashcards yet</h2>
              <p className="mt-1 max-w-[60ch] text-caption text-text-muted">
                Every book has a deck. Open a book, choose Flashcards and add a question and its
                answer. Carrel brings each card back just before you’d forget it.
              </p>
              <Link to="/" search={{}} className="btn btn-primary mt-5">
                Go to Library
              </Link>
            </section>
          )}

          {items.length > 0 && (
            <section aria-labelledby="decks-h">
              <h2 id="decks-h" className="group-label !pt-0">
                Your decks · {plural(totalCards, 'card')}
              </h2>
              <div className="-mx-4 flex flex-col">
                {items.map((d) => (
                  <DeckRow key={d.id} deck={d} />
                ))}
              </div>
            </section>
          )}
        </div>
        <aside className="flex min-w-0 flex-col gap-6" aria-label="Your study">
          {stats.data && <Stats stats={stats.data} />}
        </aside>
      </div>
    </div>
  );
}

function DeckRow({ deck }: { deck: DeckSummary }) {
  const book = useQuery({
    queryKey: qk.book(deck.bookId),
    queryFn: () => api.book(deck.bookId),
    staleTime: 60_000,
  });
  const caption = [
    plural(deck.total, 'card'),
    deck.due > 0 ? null : nextDueCaption(deck.nextDue),
    deck.suspended ? `${deck.suspended} suspended` : null,
  ]
    .filter(Boolean)
    .join(' · ');
  return (
    <Link
      to="/study/decks/$deckId"
      params={{ deckId: deck.id }}
      className="row row-tall"
      data-testid="deck-row"
    >
      {book.data ? (
        <Cover book={book.data} variant="thumb" size="sm" className="w-10" />
      ) : (
        <span className="flex h-[60px] w-10 items-center justify-center rounded-[4px] bg-tonal text-primary">
          <Layers size={18} />
        </span>
      )}
      <span className="grow">
        <span className="truncate text-body">
          {deck.bookTitle ?? deck.title.replace(/ flashcards$/, '')}
        </span>
        <span className="truncate text-caption text-text-muted">{caption}</span>
      </span>
      {deck.due > 0 && <span className="tag tag-accent">{deck.due} due</span>}
      <ChevronRight size={20} className="text-text-muted" />
    </Link>
  );
}

// ------------------------------------------------------------------------------------- stats
function Stats({ stats }: { stats: StudyStats }) {
  const measured = hasRetention(stats);
  const retention = measured ? `${Math.round(stats.retention30d * 100)}%` : '—';
  return (
    <>
      <section className="card p-5" aria-labelledby="today-h">
        <h2 id="today-h" className="text-heading">
          Your study
        </h2>
        <dl className="mt-4 grid grid-cols-2 gap-x-4 gap-y-5">
          <Tile label="Reviews today" value={String(stats.reviewsToday)} />
          <Tile label="Minutes today" value={String(Math.round(stats.minutesToday))} />
          <Tile label="Reviews, last 30 days" value={String(stats.reviews30d)} />
          <Tile
            label="Remembered, last 30 days"
            value={retention}
            hint={
              measured ? 'Carrel aims for about 90%.' : 'Shows once cards come back for review.'
            }
          />
        </dl>
      </section>
      <StudyDays days={stats.studyDays} />
      <Forecast data={stats.forecast} />
    </>
  );
}

function Tile({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="flex flex-col">
      <dt className="order-2 text-caption text-text-muted">{label}</dt>
      <dd className="order-1 text-title tabular">{value}</dd>
      {hint && <dd className="order-3 text-[12px] leading-4 text-text-muted">{hint}</dd>}
    </div>
  );
}

function isoDay(d: Date) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** Last ~17 weeks, one square per day; a filled square is a day you reviewed. No streak counting. */
function StudyDays({ days }: { days: string[] }) {
  const set = useMemo(() => new Set(days.map((d) => d.slice(0, 10))), [days]);
  const weeks = useMemo(() => {
    const today = new Date();
    const end = new Date(today.getFullYear(), today.getMonth(), today.getDate());
    const start = new Date(end);
    start.setDate(end.getDate() - 7 * 17 + 1);
    start.setDate(start.getDate() - ((start.getDay() + 6) % 7)); // back to Monday
    const cols: { date: Date; iso: string; future: boolean }[][] = [];
    const cur = new Date(start);
    while (cur <= end) {
      const col: { date: Date; iso: string; future: boolean }[] = [];
      for (let i = 0; i < 7; i++) {
        col.push({ date: new Date(cur), iso: isoDay(cur), future: cur > end });
        cur.setDate(cur.getDate() + 1);
      }
      cols.push(col);
    }
    return cols;
  }, []);
  const count = weeks.flat().filter((d) => set.has(d.iso)).length;
  return (
    <section className="card p-5" aria-labelledby="days-h">
      <div className="flex items-baseline justify-between gap-3">
        <h2 id="days-h" className="text-heading">
          Days you studied
        </h2>
        <span className="text-caption text-text-muted">
          {count ? `${plural(count, 'day')} in 4 months` : 'None yet'}
        </span>
      </div>
      <div className="mt-4 overflow-x-auto">
        <div
          className="flex gap-[3px]"
          role="img"
          aria-label={`You studied on ${plural(count, 'day')} in the last four months.`}
        >
          {weeks.map((col, i) => (
            <div key={i} className="flex flex-col gap-[3px]">
              {col.map((d) => (
                <span
                  key={d.iso}
                  title={
                    d.future
                      ? undefined
                      : `${d.date.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' })}${set.has(d.iso) ? ' · studied' : ''}`
                  }
                  className="block h-3 w-3 rounded-[3px]"
                  style={{
                    background: d.future
                      ? 'transparent'
                      : set.has(d.iso)
                        ? 'var(--color-progress)'
                        : 'var(--color-surface-2)',
                    boxShadow: d.future
                      ? 'none'
                      : set.has(d.iso)
                        ? 'none'
                        : 'inset 0 0 0 1px var(--color-border)',
                  }}
                />
              ))}
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}

function Forecast({ data }: { data: { date: string; count: number }[] }) {
  const [hover, setHover] = useState<number | null>(null);
  const max = Math.max(1, ...data.map((d) => d.count));
  const total = data.reduce((s, d) => s + d.count, 0);
  const label = (iso: string, i: number) => {
    if (i === 0) return 'Today';
    if (i === 1) return 'Tomorrow';
    const [y, m, d] = iso.split('-').map(Number);
    return new Date(y, m - 1, d).toLocaleDateString(undefined, {
      weekday: 'short',
      month: 'short',
      day: 'numeric',
    });
  };
  const shown = hover != null ? data[hover] : null;
  return (
    <section className="card p-5" aria-labelledby="fc-h">
      <div className="flex items-baseline justify-between gap-3">
        <h2 id="fc-h" className="text-heading">
          Next 14 days
        </h2>
        <span className="text-caption text-text-muted tabular" aria-live="polite">
          {shown
            ? `${label(shown.date, hover!)} · ${plural(shown.count, 'card')}`
            : total
              ? `${plural(total, 'card')} coming up`
              : 'Nothing scheduled'}
        </span>
      </div>
      <div
        className="relative mt-4 flex h-28 items-end gap-[2px]"
        onMouseLeave={() => setHover(null)}
      >
        {data.map((d, i) => {
          const h = d.count ? Math.max(4, (d.count / max) * 100) : 0;
          return (
            <button
              key={d.date}
              type="button"
              className="group relative flex h-full flex-1 items-end justify-center rounded-sm focus-visible:outline-offset-0"
              onMouseEnter={() => setHover(i)}
              onFocus={() => setHover(i)}
              onBlur={() => setHover(null)}
              aria-label={`${label(d.date, i)}: ${plural(d.count, 'card')}`}
            >
              <span
                className="block w-full max-w-5 rounded-t-[4px] transition-opacity"
                style={{
                  height: `${h}%`,
                  background: 'var(--color-primary)',
                  opacity: hover == null || hover === i ? 1 : 0.45,
                }}
              />
              {d.count === 0 && (
                <span className="absolute bottom-0 block h-[2px] w-full max-w-5 rounded-[4px] bg-border" />
              )}
            </button>
          );
        })}
      </div>
      <div className="mt-2 flex justify-between text-[12px] leading-4 text-text-muted">
        <span>Today</span>
        <span>In a week</span>
        <span>2 weeks</span>
      </div>
      <table className="sr-only">
        <caption>Cards due each day for the next 14 days</caption>
        <tbody>
          {data.map((d, i) => (
            <tr key={d.date}>
              <th>{label(d.date, i)}</th>
              <td>{d.count}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}
