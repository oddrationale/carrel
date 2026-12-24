import { useState } from 'react';
import { Link, useNavigate, useParams, useRouter, useSearch } from '@tanstack/react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ChevronLeft,
  Download,
  Ellipsis,
  ExternalLink,
  Eye,
  EyeOff,
  Sparkles,
  Trash2,
  Users,
} from 'lucide-react';
import { changedSince, changeWhoSees, NOT_KNOWN, wasRefused } from '@carrel/client';
import {
  derivedKindLabel,
  derivedSeenBy,
  derivedSharing,
  EDITION_SHARING,
  editionSharingDone,
  isAiMade,
  othersProvenanceLine,
  provenanceLine,
  type BookDetail,
  type DerivedItemDetail,
  type EditionSharing,
  type PreviewResponse,
} from '@carrel/shared';
import { api, ApiError, errorMessage, qk } from '../lib/api';
import { howSure, useHowSure } from '../lib/how-sure';
import { ShowFileDialog } from '../components/ShowFileDialog';
import { WhoSees } from '../components/WhoSees';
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
  const { bookId: linked, itemId } = useParams({
    from: '/authed/shell/books/$bookId/notes/$itemId',
  });
  const { v } = useSearch({ from: '/authed/shell/books/$bookId/notes/$itemId' });
  const item = useQuery({ queryKey: qk.derived(itemId, v), queryFn: () => api.derived(itemId, v) });
  // The book it's in now: it may have moved since the link to it was made.
  const bookId = item.data?.bookId ?? linked;
  const book = useQuery({
    queryKey: qk.book(bookId),
    queryFn: () => api.book(bookId),
    enabled: !item.isPending,
  });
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
      book={book.data}
      onBack={back}
    />
  );
}

function NotesView({
  item,
  book,
  onBack,
}: {
  item: DerivedItemDetail;
  book: BookDetail | undefined;
  onBack: () => void;
}) {
  const [shown, setShown] = useState(!goesPast(item, book?.furthest));
  const [confirm, setConfirm] = useState(false);
  /** Before others get to read it, they are asked, with what the others will see. */
  const [showing, setShowing] = useState<'share' | 'show' | null>(null);
  const [changed, setChanged] = useState(false);
  const sharing = book && derivedSharing(book, item);
  const sure = useHowSure()(item.bookId, book ? [book, item] : [item]) === 'now';
  // (While it isn't sure who reads it, somebody may.)
  const readByOthers = !sure || !!(item.shared && (book?.shared || book?.sharedBy));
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
  const changeWhoReads = useMutation({
    mutationFn: ({ what, agreed }: { what: EditionSharing; agreed?: PreviewResponse }) =>
      howSure.change([item.bookId], () =>
        changeWhoSees(api, { type: 'item', id: item.id }, what, agreed?.mark),
      ),
    onSuccess: (now, { what }) => {
      setShowing(null);
      // (As it is now: the book's owner may have hidden it since it was looked at.)
      say(
        editionSharingDone(
          what,
          now.hiddenByOwner ? (book?.sharedBy?.name ?? 'the book’s owner') : undefined,
        ),
      );
    },
    onError: (e) => {
      // It's something else by now: the question stays, and is asked again as things are.
      if (changedSince(e)) {
        setChanged(true);
        return void qc.invalidateQueries({ queryKey: ['preview'] });
      }
      // (Closed first: a snackbar isn't drawn over a dialog.)
      setShowing(null);
      say(wasRefused(e) ? errorMessage(e) : NOT_KNOWN);
    },
    onSettled: () => void qc.invalidateQueries({ queryKey: ['library'] }),
  });
  const chooseWhoReads = (what: EditionSharing) => {
    setChanged(false);
    if (what === 'share' || what === 'show') setShowing(what);
    else changeWhoReads.mutate({ what });
  };
  const ai = isAiMade(
    item.history.find((h) => h.version === item.shown)?.provenance ?? item.provenance,
  );
  const prov = item.history.find((h) => h.version === item.shown)?.provenance ?? item.provenance;
  const when = item.history.find((h) => h.version === item.shown)?.createdAt ?? item.updatedAt;
  const fileUrl = `${item.contentUrl}?version=${item.shown}`;

  return (
    <article className="mx-auto flex max-w-[760px] flex-col gap-6" aria-labelledby="notes-title">
      <div className="-mx-2 -mt-2 flex items-center justify-between lg:-mt-4">
        <button type="button" className="iconbtn" onClick={onBack} aria-label="Back">
          <ChevronLeft size={24} />
        </button>
        {/* (Someone else's can only be hidden, and only by the book's owner.) */}
        {(sharing || !item.by) && (
          <MenuButton label="More actions" icon={<Ellipsis size={24} />}>
            {(close) => (
              <>
                {sharing && (
                  <button
                    role="menuitem"
                    type="button"
                    disabled={!sure}
                    onClick={() => (close(), chooseWhoReads(sharing))}
                  >
                    {sharing === 'hide' ? (
                      <EyeOff size={20} strokeWidth={1.75} />
                    ) : sharing === 'show' ? (
                      <Eye size={20} strokeWidth={1.75} />
                    ) : (
                      <Users size={20} strokeWidth={1.75} />
                    )}
                    {EDITION_SHARING[sharing].label}
                  </button>
                )}
                {!item.by && (
                  <button
                    role="menuitem"
                    type="button"
                    className="danger"
                    onClick={() => (close(), setConfirm(true))}
                  >
                    <Trash2 size={20} strokeWidth={1.75} /> Remove
                  </button>
                )}
              </>
            )}
          </MenuButton>
        )}
      </div>
      <header className="flex flex-col gap-2">
        <p className="text-caption text-text-muted">
          {derivedKindLabel(item.kind)} · {book?.title}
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
            {[
              item.by && `Shared by ${item.by.name}`,
              item.by ? othersProvenanceLine(prov) : provenanceLine(prov),
              dateLabel(when),
            ]
              .filter(Boolean)
              .join(' · ')}
          </span>
          {book && <WhoSees book={book} seen={derivedSeenBy(book, item)} by={item} />}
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
          <div className="flex flex-col items-start gap-3">
            <p className="text-body text-text-muted">This is kept as a file.</p>
            <div className="flex flex-wrap gap-2">
              <a className="btn" href={fileUrl} target="_blank" rel="noopener">
                <ExternalLink size={18} /> Open it
              </a>
              <a className="btn" href={fileUrl} download>
                <Download size={18} /> Download
              </a>
            </div>
          </div>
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
          deleted. {readByOthers && 'Others here who can read it now lose it too. '}This can’t be
          undone.
        </p>
      </Dialog>
      {showing && (
        <ShowFileDialog
          one={{ type: 'item', id: item.id }}
          what={showing}
          problem={changed ? 'It changed while you were looking. Look again.' : undefined}
          busy={changeWhoReads.isPending}
          onYes={(agreed) => changeWhoReads.mutate({ what: showing, agreed })}
          onClose={() => setShowing(null)}
        />
      )}
    </article>
  );
}
