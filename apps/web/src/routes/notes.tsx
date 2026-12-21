import { useState } from 'react';
import { Link, useNavigate, useParams, useRouter, useSearch } from '@tanstack/react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronLeft, Ellipsis, EyeOff, Sparkles, Trash2 } from 'lucide-react';
import { derivedKindLabel, isAiMade, provenanceLine, type DerivedItemDetail } from '@carrel/shared';
import { api, ApiError, errorMessage, qk } from '../lib/api';
import { Markdown } from '../components/Markdown';
import { MenuButton } from '../components/Menu';
import { Dialog } from '../components/Dialog';
import { useSnack } from '../components/Snackbar';
import { EmptyState, PageLoading } from '../components/ui';

const dateLabel = (iso: string) =>
  new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });

/** True when an item reaches past the furthest place in the book (spoiler protection). */
export function goesPast(item: { reaches?: number }, furthest: number | undefined) {
  return item.reaches != null && item.reaches > (furthest ?? 0) + 0.01;
}

/** A summary, chapter notes or another readable item made from a book. */
export function NotesPage() {
  const { bookId, itemId } = useParams({ from: '/authed/shell/books/$bookId/notes/$itemId' });
  const { v } = useSearch({ from: '/authed/shell/books/$bookId/notes/$itemId' });
  const book = useQuery({ queryKey: qk.book(bookId), queryFn: () => api.book(bookId) });
  const item = useQuery({ queryKey: qk.derived(itemId, v), queryFn: () => api.derived(itemId, v) });
  const router = useRouter();
  const back = () =>
    window.history.length > 1
      ? router.history.back()
      : router.navigate({ to: '/books/$bookId', params: { bookId } });

  if (item.isPending || book.isPending) return <PageLoading />;
  if (item.isError) {
    const nf = item.error instanceof ApiError && item.error.status === 404;
    return (
      <EmptyState
        title={nf ? 'This isn’t here any more' : 'This couldn’t be loaded'}
        action={
          <Link to="/books/$bookId" params={{ bookId }} className="btn btn-primary">
            Go to the book
          </Link>
        }
      >
        {nf ? 'It may have been removed.' : errorMessage(item.error)}
      </EmptyState>
    );
  }
  return (
    <NotesView
      key={`${itemId}-${item.data.shown}`}
      item={item.data}
      bookTitle={book.data?.title ?? ''}
      furthest={book.data?.furthest}
      onBack={back}
    />
  );
}

function NotesView({
  item,
  bookTitle,
  furthest,
  onBack,
}: {
  item: DerivedItemDetail;
  bookTitle: string;
  furthest?: number;
  onBack: () => void;
}) {
  const [shown, setShown] = useState(!goesPast(item, furthest));
  const [confirm, setConfirm] = useState(false);
  const navigate = useNavigate();
  const qc = useQueryClient();
  const say = useSnack();
  const remove = useMutation({
    mutationFn: () => api.deleteDerived(item.id),
    onSuccess: async () => {
      setConfirm(false);
      void qc.invalidateQueries({ queryKey: qk.book(item.bookId) });
      await navigate({ to: '/books/$bookId', params: { bookId: item.bookId } });
      say(`Removed “${item.title}”.`);
    },
    onError: (e) => say(errorMessage(e)),
  });
  const ai = isAiMade(
    item.history.find((h) => h.version === item.shown)?.provenance ?? item.provenance,
  );
  const prov = item.history.find((h) => h.version === item.shown)?.provenance ?? item.provenance;
  const when = item.history.find((h) => h.version === item.shown)?.createdAt ?? item.updatedAt;

  return (
    <article className="mx-auto flex max-w-[760px] flex-col gap-6" aria-labelledby="notes-title">
      <div className="-mx-2 -mt-2 flex items-center justify-between lg:-mt-4">
        <button type="button" className="iconbtn" onClick={onBack} aria-label="Back">
          <ChevronLeft size={24} />
        </button>
        <MenuButton label="More actions" icon={<Ellipsis size={24} />}>
          {(close) => (
            <button
              role="menuitem"
              type="button"
              className="danger"
              onClick={() => (close(), setConfirm(true))}
            >
              <Trash2 size={20} strokeWidth={1.75} /> Remove
            </button>
          )}
        </MenuButton>
      </div>
      <header className="flex flex-col gap-2">
        <p className="text-caption text-text-muted">
          {derivedKindLabel(item.kind)} · {bookTitle}
          {item.scope.chapter ? ` · ${item.scope.chapter}` : ''}
        </p>
        <h1 id="notes-title" className="text-title md:text-display" style={{ textWrap: 'balance' }}>
          {item.title}
        </h1>
        <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-caption text-text-muted">
          {ai && (
            <span className="chip !min-h-7 !px-2.5" data-testid="ai-made">
              <Sparkles size={15} strokeWidth={1.75} /> AI-made
            </span>
          )}
          <span>
            {provenanceLine(prov)} · {dateLabel(when)}
          </span>
        </p>
        {item.versions > 1 && (
          <div className="flex flex-wrap gap-2" role="group" aria-label="Versions">
            {item.history.map((h) => (
              <Link
                key={h.version}
                to="/books/$bookId/notes/$itemId"
                params={{ bookId: item.bookId, itemId: item.id }}
                search={{ v: h.version === item.version ? undefined : h.version }}
                className="chip"
                aria-current={h.version === item.shown ? 'page' : undefined}
              >
                Version {h.version}
                {h.version === item.version ? ' (newest)' : ''}
              </Link>
            ))}
          </div>
        )}
      </header>
      <div className="divider !my-0" />
      {shown ? (
        item.body != null ? (
          <Markdown text={item.body} />
        ) : (
          <p className="text-body text-text-muted">
            This is kept as a file.{' '}
            <a className="text-primary underline" href={`${item.contentUrl}?version=${item.shown}`}>
              Open it
            </a>
          </p>
        )
      ) : (
        <div className="tonal-card flex flex-col items-start gap-3 p-5" data-testid="spoiler-gate">
          <p className="flex items-center gap-2 text-body-strong">
            <EyeOff size={20} strokeWidth={1.75} /> This goes past where you are
          </p>
          <p className="text-caption text-text-muted">
            It covers parts of the book you haven’t reached yet, so it may give things away.
          </p>
          <button type="button" className="btn" onClick={() => setShown(true)}>
            Show it anyway
          </button>
        </div>
      )}
      <Dialog
        open={confirm}
        onClose={() => setConfirm(false)}
        title="Remove this?"
        footer={
          <>
            <span className="flex-1" />
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => setConfirm(false)}
              data-autofocus
            >
              Keep it
            </button>
            <button
              type="button"
              className="btn btn-danger-outline"
              disabled={remove.isPending}
              onClick={() => remove.mutate()}
            >
              Remove
            </button>
          </>
        }
      >
        <p className="text-body">
          “{item.title}”{item.versions > 1 ? ` and its ${item.versions} versions` : ''} will be
          deleted. This can’t be undone.
        </p>
      </Dialog>
    </article>
  );
}
