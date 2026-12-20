import { useMemo, useState } from 'react';
import { Link, useParams } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import { ChevronLeft, ChevronRight, Layers, Plus } from 'lucide-react';
import type { Card } from '@carrel/shared';
import { api, ApiError, errorMessage, qk } from '../lib/api';
import { CardEditor } from '../components/CardEditor';
import { EmptyState, PageLoading, Segmented } from '../components/ui';
import { dueLabel, plural } from '../lib/format';

type Filter = 'all' | 'due' | 'suspended';

export function DeckPage() {
  const { deckId } = useParams({ from: '/authed/shell/study/decks/$deckId' });
  const deck = useQuery({
    queryKey: qk.deck(deckId),
    queryFn: () => api.deck(deckId),
    retry: false,
  });
  const [filter, setFilter] = useState<Filter>('all');
  const [editing, setEditing] = useState<Card | null | 'new'>(null);

  // An empty deck (every book has one) isn't served by GET /decks/:id on some servers; fall back to the book.
  const notFound = deck.isError && deck.error instanceof ApiError && deck.error.status === 404;
  const now = Date.now();

  const groups = useMemo(() => {
    const cards = deck.data?.cards ?? [];
    const active = cards.filter((c) => !c.suspended);
    const nw = active.filter((c) => c.state === 'new');
    const dueNow = active.filter((c) => c.state !== 'new' && new Date(c.due).getTime() <= now);
    const later = active
      .filter((c) => c.state !== 'new' && new Date(c.due).getTime() > now)
      .sort((a, b) => a.due.localeCompare(b.due));
    const suspended = cards.filter((c) => c.suspended);
    return { nw, dueNow, later, suspended, total: cards.length };
  }, [deck.data, now]);

  if (deck.isPending) return <PageLoading />;
  if (deck.isError && !notFound)
    return <EmptyState title="This deck couldn’t be loaded">{errorMessage(deck.error)}</EmptyState>;
  if (notFound || !deck.data) {
    return (
      <EmptyState
        title="This deck isn’t here"
        action={
          <Link to="/study" className="btn btn-primary">
            Go to Study
          </Link>
        }
      >
        The book may have been deleted.
      </EmptyState>
    );
  }

  const d = deck.data.deck;
  const bookTitle = d.bookTitle ?? d.title.replace(/ flashcards$/, '');
  const due = d.due;
  const minutes = Math.max(1, Math.round((due * 10) / 60));
  const show = {
    nw: filter !== 'suspended',
    dueNow: filter !== 'suspended',
    later: filter === 'all',
    suspended: filter !== 'due',
  };

  return (
    <div className="mx-auto flex max-w-[880px] flex-col gap-5">
      <div className="-mx-2 -mt-2 flex items-center gap-1 lg:-mt-4">
        <Link to="/study" className="iconbtn" aria-label="Back to Study">
          <ChevronLeft size={24} />
        </Link>
        <span className="flex-1" />
        <button
          type="button"
          className="btn btn-sm"
          onClick={() => setEditing('new')}
          data-testid="add-card"
        >
          <Plus size={18} /> Add card
        </button>
      </div>
      <header>
        <h1 className="text-title md:text-display">{bookTitle} flashcards</h1>
        <p className="mt-1 text-caption text-text-muted">
          {plural(groups.total, 'card')} ·{' '}
          <Link
            to="/books/$bookId"
            params={{ bookId: d.bookId }}
            className="hover:text-text hover:underline"
          >
            Go to the book
          </Link>
        </p>
      </header>

      {groups.total > 0 && (
        <Segmented<Filter>
          label="Show cards"
          className="max-w-[480px]"
          value={filter}
          onChange={setFilter}
          options={[
            { value: 'all', label: 'All', count: groups.total },
            { value: 'due', label: 'Due', count: due },
            { value: 'suspended', label: 'Suspended', count: groups.suspended.length },
          ]}
        />
      )}

      {due > 0 && filter !== 'suspended' && (
        <div className="tonal-card flex items-center gap-3 py-3 pr-3 pl-5">
          <div className="min-w-0 flex-1">
            <p className="text-body-strong">{plural(due, 'card')} due</p>
            <p className="text-caption text-text-muted">About {plural(minutes, 'minute')}</p>
          </div>
          <Link
            to="/study/review"
            search={{ deckId }}
            className="btn btn-primary"
            data-testid="deck-review"
          >
            Review
          </Link>
        </div>
      )}

      {groups.total === 0 ? (
        <EmptyState
          icon={<Layers size={26} />}
          title="No cards yet"
          action={
            <button type="button" className="btn btn-primary" onClick={() => setEditing('new')}>
              <Plus size={20} /> Add a card
            </button>
          }
        >
          Write a question on one side and its answer on the other. Carrel brings each card back
          just before you’d forget it.
        </EmptyState>
      ) : (
        <div className="flex flex-col">
          {show.nw && groups.nw.length > 0 && (
            <Group
              title={`New · ${groups.nw.length}`}
              cards={groups.nw}
              onOpen={setEditing}
              trail={() => ''}
            />
          )}
          {show.dueNow && groups.dueNow.length > 0 && (
            <Group title="Due now" cards={groups.dueNow} onOpen={setEditing} trail={() => ''} />
          )}
          {show.later && groups.later.length > 0 && (
            <Group
              title={`Later · ${groups.later.length}`}
              cards={groups.later}
              onOpen={setEditing}
              trail={(c) => dueLabel(c.due)}
            />
          )}
          {show.suspended && groups.suspended.length > 0 && (
            <Group
              title={`Suspended · ${groups.suspended.length}`}
              cards={groups.suspended}
              onOpen={setEditing}
              trail={() => ''}
              muted
            />
          )}
          {filter === 'due' && !groups.nw.length && !groups.dueNow.length && (
            <p className="py-8 text-center text-caption text-text-muted">
              Nothing is due in this deck.
            </p>
          )}
          {filter === 'suspended' && !groups.suspended.length && (
            <p className="py-8 text-center text-caption text-text-muted">No suspended cards.</p>
          )}
        </div>
      )}

      <CardEditor
        open={editing !== null}
        onClose={() => setEditing(null)}
        card={editing === 'new' ? null : editing}
        bookId={d.bookId}
      />
    </div>
  );
}

function Group({
  title,
  cards,
  onOpen,
  trail,
  muted,
}: {
  title: string;
  cards: Card[];
  onOpen: (c: Card) => void;
  trail: (c: Card) => string;
  muted?: boolean;
}) {
  return (
    <section>
      <h2 className="group-label">{title}</h2>
      <ul className="flex flex-col">
        {cards.map((c) => (
          <li key={c.id} className="border-b border-border last:border-b-0">
            <button
              type="button"
              className="row -mx-4 !w-[calc(100%+32px)] !py-3"
              onClick={() => onOpen(c)}
              data-testid="card-row"
            >
              <span className="grow gap-0.5">
                <span className={`clamp2 text-body ${muted ? 'text-text-muted' : ''}`}>
                  {c.question}
                </span>
                <span className="truncate text-caption text-text-muted">{c.answer}</span>
              </span>
              <span className="trail" data-testid="card-trail">
                {trail(c)}
                <ChevronRight size={20} />
              </span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
