import { useEffect, useRef, useState } from 'react';
import { Link } from '@tanstack/react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ChevronLeft,
  ChevronRight,
  Ellipsis,
  File,
  Folder,
  FolderOpen,
  Plus,
  RefreshCw,
  TriangleAlert,
  Trash2,
} from 'lucide-react';
import {
  editionName,
  movedSharing,
  type BookDetail,
  type Job,
  type NeedsLook,
  type PersonOnServer,
  type Source,
  type Edition,
} from '@carrel/shared';
import { useShareChoice } from '../lib/share-choice';
import { api, ApiError, errorMessage, qk } from '../lib/api';
import { howSure } from '../lib/how-sure';
import { Cover } from '../components/Cover';
import { Dialog } from '../components/Dialog';
import { MenuButton } from '../components/Menu';
import { MovedSharing } from '../components/MovedSharing';
import { SendBooks } from '../components/SendBooks';
import { useSnack } from '../components/Snackbar';
import { PageLoading, ProgressBar, Spinner } from '../components/ui';
import {
  removalError,
  removalPreview,
  RemoveEditionDialog,
} from '../components/RemoveEditionDialog';
import { audio } from '../audio/engine';
import { ago, authorLine, bytes, dateAndTime, pct, plural } from '../lib/format';
import { libraryHomeOptions } from '../lib/library-queries';
import { useRunsServer } from '../lib/me';

/** Settings → Upload books: files from this device, and for whoever runs the server, the folders it watches. */
export function SourcesPage() {
  const runs = useRunsServer() ?? false;
  const sources = useQuery({ queryKey: qk.sources, queryFn: api.sources, enabled: runs });
  const people = useQuery({ queryKey: qk.people, queryFn: api.people, enabled: runs });
  // (Whose a folder is only matters when there is someone else.)
  const others = (people.data?.people.length ?? 1) > 1;
  const needs = useQuery({ queryKey: qk.needs, queryFn: api.needsALook });
  const jobs = useQuery({
    queryKey: qk.jobs,
    queryFn: () => api.jobs(),
    refetchInterval: (q) =>
      q.state.data?.items.some((j) => j.status === 'running' || j.status === 'queued')
        ? 4000
        : false,
  });
  const home = useQuery({ queryKey: qk.home, queryFn: api.libraryHome });
  const qc = useQueryClient();
  const say = useSnack();
  const [adding, setAdding] = useState(false);
  const [removing, setRemoving] = useState<Source | null>(null);
  const watching = useRef(new Set<string>());

  const active = (jobs.data?.items ?? []).filter(
    (j) => j.status === 'running' || j.status === 'queued',
  );

  // Tell the user how a scan they started went, once it finishes (status arrives over SSE).
  useEffect(() => {
    for (const j of jobs.data?.items ?? []) {
      if (watching.current.has(j.id) && (j.status === 'done' || j.status === 'failed')) {
        watching.current.delete(j.id);
        say(
          j.status === 'failed'
            ? j.error || 'The scan didn’t finish.'
            : scanSentence(j, sources.data?.length ?? 0),
        );
      }
    }
  }, [jobs.data, say, sources.data?.length]);

  const scan = useMutation({
    mutationFn: (sourceId?: string) => api.scan(sourceId),
    onSuccess: ({ job }) => {
      watching.current.add(job.id);
      qc.setQueryData<{ items: Job[] }>(qk.jobs, (old) => ({
        items: [job, ...(old?.items ?? []).filter((j) => j.id !== job.id)],
      }));
      void qc.invalidateQueries({ queryKey: qk.sources });
    },
    onError: (e) => say(errorMessage(e)),
  });

  const remove = useMutation({
    mutationFn: (id: string) => api.deleteSource(id),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: qk.sources });
      setRemoving(null);
      say('Stopped watching that folder. Its books stay in your library.');
    },
    onError: (e) => say(errorMessage(e)),
  });

  if ((runs && sources.isPending) || needs.isPending) return <PageLoading />;
  const list = sources.data ?? [];
  // (Adding what was sent from here is a job too, and doesn't keep anyone from scanning.)
  const scanning = active.some((j) => j.kind === 'scan');
  const items = needs.data?.items ?? [];
  const lastScan = list
    .map((s) => s.lastScanAt)
    .filter((t): t is string => !!t)
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
    .pop();
  const weekAgo = Date.now() - 7 * 86400_000;
  const recent = (home.data?.recentlyAdded ?? []).filter(
    (b) => new Date(b.addedAt).getTime() > weekAgo,
  );

  return (
    <div className="mx-auto flex max-w-[880px] flex-col gap-2">
      <div className="-mx-2 -mt-2 flex items-center lg:-mt-4">
        <Link to="/settings" className="iconbtn" aria-label="Back to Settings">
          <ChevronLeft size={24} />
        </Link>
      </div>
      <h1 className="text-display">Upload books</h1>

      <SendBooks jobs={jobs.data?.items ?? []} />

      {active.length > 0 && (
        <div
          className="tonal-card mt-4 flex flex-col gap-2 px-5 py-4"
          role="status"
          data-testid="job-status"
        >
          {active.map((j) => (
            <div key={j.id} className="flex flex-col gap-2">
              <div className="flex items-center gap-3">
                <Spinner className="!h-4 !w-4 text-primary" label="" />
                <p className="min-w-0 flex-1 text-body">
                  {j.label || (j.kind === 'scan' ? 'Checking your folders…' : 'Importing…')}
                </p>
                {typeof j.progress === 'number' && j.progress > 0 && (
                  <span className="text-caption text-text-muted tabular">
                    {Math.round(j.progress * 100)}%
                  </span>
                )}
              </div>
              {typeof j.progress === 'number' && (
                <ProgressBar fraction={j.progress} label="Progress" />
              )}
            </div>
          ))}
        </div>
      )}

      {items.length > 0 && (
        <section aria-labelledby="needs-h">
          <h2 id="needs-h" className="group-label">
            Needs a look · {items.length}
          </h2>
          <p className="-mt-1 mb-3 text-caption text-text-muted">
            These are already in your library. Fix them when you like.
          </p>
          <div className="card divide-y divide-border">
            {items.map((n) => (
              <NeedsLookRow key={n.id} item={n} />
            ))}
          </div>
        </section>
      )}

      {runs && (
        <section aria-labelledby="folders-h">
          <h2 id="folders-h" className="group-label">
            Folders on your server
          </h2>
          <p className="-mt-1 mb-3 text-caption text-text-muted">
            New books in these folders show up on their own.
            {lastScan ? ` Last checked ${ago(lastScan)}.` : ''}
          </p>
          <div className="card divide-y divide-border">
            {list.length === 0 && (
              <p className="px-4 py-6 text-caption text-text-muted">No folders yet.</p>
            )}
            {list.map((s) => (
              <div
                key={s.id}
                className="flex min-h-[72px] items-center gap-4 py-3 pr-2 pl-4"
                data-testid="source-row"
              >
                <Folder size={22} strokeWidth={1.75} className="flex-none text-text-muted" />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-body">{s.label}</p>
                  <p className="truncate text-caption text-text-muted">
                    {s.path === '.' ? 'The sources folder' : `/${s.path}`} ·{' '}
                    {plural(s.bookCount, 'book')}
                    {others && s.person && ` for ${s.person.name}`}
                  </p>
                  {s.person?.removed && (
                    <p className="text-caption text-text-muted">
                      Paused, because {s.person.name} was removed.
                    </p>
                  )}
                  {s.status === 'error' && s.error && (
                    <p className="flex items-start gap-1.5 text-caption text-warning">
                      <TriangleAlert size={15} className="mt-0.5 flex-none" /> {s.error}
                    </p>
                  )}
                </div>
                {s.status === 'scanning' && (
                  <span className="flex items-center gap-2 text-caption text-text-muted">
                    <Spinner className="!h-4 !w-4" label="" /> Checking…
                  </span>
                )}
                <MenuButton label={`Options for ${s.label}`} icon={<Ellipsis size={22} />}>
                  {(close) => (
                    <>
                      {!s.person?.removed && (
                        <button
                          role="menuitem"
                          type="button"
                          onClick={() => (close(), scan.mutate(s.id))}
                        >
                          <RefreshCw size={20} strokeWidth={1.75} /> Check this folder now
                        </button>
                      )}
                      <button
                        role="menuitem"
                        type="button"
                        className="danger"
                        onClick={() => (close(), setRemoving(s))}
                      >
                        <Trash2 size={20} strokeWidth={1.75} /> Stop watching
                      </button>
                    </>
                  )}
                </MenuButton>
              </div>
            ))}
          </div>
          <div className="mt-4 flex flex-wrap gap-2">
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => setAdding(true)}
              data-testid="add-source"
            >
              <Plus size={18} /> Add a folder
            </button>
            <button
              type="button"
              className="btn btn-sm btn-text"
              onClick={() => scan.mutate(undefined)}
              disabled={scan.isPending || scanning}
              data-testid="scan-now"
            >
              {scanning ? 'Scanning…' : 'Scan now'}
            </button>
          </div>
        </section>
      )}

      {recent.length > 0 && (
        <section aria-labelledby="recent-h">
          <h2 id="recent-h" className="group-label">
            Added this week
          </h2>
          <div className="-mx-4 flex flex-col">
            {recent.map((b) => (
              <Link
                key={b.id}
                to="/books/$bookId"
                params={{ bookId: b.id }}
                className="row row-tall"
              >
                <Cover book={b} variant="thumb" size="sm" className="w-10" />
                <span className="grow">
                  <span className="truncate text-body">{b.title}</span>
                  <span className="truncate text-caption text-text-muted">
                    {b.hasEbook && b.hasAudiobook
                      ? 'Ebook and audiobook'
                      : b.hasAudiobook
                        ? 'Audiobook'
                        : 'Ebook'}{' '}
                    · {authorLine(b.authors)} · {ago(b.addedAt)}
                  </span>
                </span>
                <ChevronRight size={20} className="text-text-muted" />
              </Link>
            ))}
          </div>
        </section>
      )}

      <AddSourceDialog
        people={people.data?.people.filter((p) => !p.removedAt) ?? []}
        open={adding}
        onClose={() => setAdding(false)}
        onAdded={(s) => {
          setAdding(false);
          say(`Watching ${s.label}. New books will show up on their own.`);
        }}
      />
      <Dialog
        open={!!removing}
        onClose={() => setRemoving(null)}
        title="Stop watching this folder?"
        footer={
          <>
            <span className="flex-1" />
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => setRemoving(null)}
              data-autofocus
            >
              Keep watching
            </button>
            <button
              type="button"
              className="btn btn-danger-outline"
              onClick={() => removing && remove.mutate(removing.id)}
              disabled={remove.isPending}
            >
              Stop watching
            </button>
          </>
        }
      >
        <p className="text-body">
          Carrel stops looking for new books in{' '}
          <strong className="font-medium">{removing?.label}</strong>. Books already in your library
          stay there.
        </p>
      </Dialog>
    </div>
  );
}

function scanSentence(j: Job, folders: number): string {
  if (j.label && !/^scan/i.test(j.label)) {
    const l = j.label.replace(/\.$/, '');
    return /nothing new/i.test(l) ? `Checked ${plural(folders, 'folder')}. Nothing new.` : `${l}.`;
  }
  return `Checked ${plural(folders, 'folder')}.`;
}

function NeedsLookRow({ item }: { item: NeedsLook }) {
  const qc = useQueryClient();
  const say = useSnack();
  const book = useQuery({
    queryKey: qk.book(item.bookId ?? ''),
    queryFn: () => api.book(item.bookId!),
    enabled: !!item.bookId,
    retry: false,
    staleTime: 60_000,
  });
  const candidate = useQuery({
    queryKey: qk.book(item.candidateBookId ?? ''),
    queryFn: () => api.book(item.candidateBookId!),
    enabled: !!item.candidateBookId,
    retry: false,
    staleTime: 60_000,
  });
  const [asking, setAsking] = useState<'merge' | 'remove' | null>(null);
  /** When merging: let everyone see what joins a shared book */
  const tick = useShareChoice();
  const share = tick.isFor([item.bookId], item.candidateBookId);
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: qk.needs });
    void qc.invalidateQueries({ queryKey: ['library'] });
  };
  /** Someone or something else was here first: an agent, another device. */
  const dealtWith = () => {
    setAsking(null);
    say('That was dealt with already.');
    refresh();
  };
  const isGone = (e: unknown) =>
    e instanceof ApiError && (e.code === 'settled' || e.status === 404);
  const act = useMutation({
    mutationFn: (action: 'merge' | 'dismiss') =>
      howSure.change(
        action === 'merge' ? [item.bookId ?? '', item.candidateBookId ?? ''] : [],
        () => api.resolveNeedsALook(item.id, action, action === 'merge' && share),
      ),
    onSuccess: (_r, action) => {
      setAsking(null);
      refresh();
      say(
        action === 'dismiss'
          ? 'Dismissed. It stays in your library as it is.'
          : `Merged into ${candidate.data?.title ?? item.title}.`,
      );
    },
    onError: (e, action) => {
      if (isGone(e)) return dealtWith();
      // (While it asks, the dialog says why it didn't work.)
      if (action === 'dismiss')
        say(e instanceof ApiError ? errorMessage(e) : 'That didn’t work. Try again.');
      refresh();
    },
  });
  // The copy itself is removed, with the mark of what was agreed to: it doesn't go if anything is different by
  // then, such as the other copy. Its row here goes with it.
  const removeCopy = useMutation({
    mutationFn: (mark: string) => api.removeEdition(item.editionId!, mark),
    onSuccess: () => {
      setAsking(null);
      if (audio.getSnapshot().editionId === item.editionId) audio.close();
      refresh();
      say('Removed the second copy.');
    },
    onError: (e) => {
      if (isGone(e)) return dealtWith();
      // The question stays open, so it is asked again as things are.
      void qc.invalidateQueries({ queryKey: ['preview'] });
      refresh();
    },
  });
  const removes = item.action === 'merge' && item.kind === 'duplicate';
  return (
    <div
      className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3 sm:flex-nowrap"
      data-testid="needs-row"
    >
      {book.data ? (
        <Cover book={book.data} variant="thumb" size="sm" className="w-10" />
      ) : (
        <span className="flex h-[60px] w-10 flex-none items-center justify-center rounded-[4px] border border-border bg-surface-2 text-text-muted">
          <File size={18} strokeWidth={1.75} />
        </span>
      )}
      <div className="min-w-0 flex-1">
        <p className="text-body sm:truncate" title={item.title}>
          {item.title}
        </p>
        <p className="flex items-center gap-1.5 text-caption text-warning">
          <TriangleAlert size={15} className="flex-none" /> {item.reason}
        </p>
        <p className="text-caption text-text-muted sm:truncate">
          {item.caption ?? `From ${item.sourceLabel}`}
        </p>
      </div>
      {/* On a phone the buttons have a line of their own, under the explanation. */}
      <div className="flex flex-wrap gap-1 max-sm:w-full max-sm:pl-14">
        {item.action === 'merge' && !removes && (
          <button
            type="button"
            className="btn btn-sm btn-text"
            onClick={() => (tick.clear(), setAsking('merge'))}
            disabled={act.isPending}
          >
            Merge…
          </button>
        )}
        {removes &&
          (item.editionId ? (
            <button
              type="button"
              className="btn btn-sm btn-text"
              onClick={() => setAsking('remove')}
              disabled={removeCopy.isPending}
            >
              Remove this copy…
            </button>
          ) : (
            // Without knowing which copy would go, the book is the place to choose.
            item.bookId && (
              <Link
                to="/books/$bookId"
                params={{ bookId: item.bookId }}
                className="btn btn-sm btn-text"
              >
                Open the book
              </Link>
            )
          ))}
        <button
          type="button"
          className="btn btn-sm btn-text !text-text-muted"
          onClick={() => act.mutate('dismiss')}
          disabled={act.isPending}
        >
          Dismiss
        </button>
      </div>
      {asking === 'merge' && item.bookId && item.candidateBookId && (
        <MergeDialog
          fromId={item.bookId}
          intoId={item.candidateBookId}
          busy={act.isPending}
          problem={act.error && act.variables === 'merge' ? errorMessage(act.error) : undefined}
          share={share}
          onShare={(on) => tick.set(on, [item.bookId], item.candidateBookId)}
          onMerge={() => act.mutate('merge')}
          onClose={() => {
            act.reset();
            tick.clear();
            setAsking(null);
          }}
        />
      )}
      {asking === 'remove' && item.bookId && item.editionId && (
        <RemoveCopyDialog
          bookId={item.bookId}
          editionId={item.editionId}
          busy={removeCopy.isPending}
          problem={removeCopy.error ? removalError(removeCopy.error) : undefined}
          onRemove={(mark) => removeCopy.mutate(mark)}
          onClose={() => {
            removeCopy.reset();
            setAsking(null);
          }}
        />
      )}
    </div>
  );
}

/** A book as it is now, not as the row behind a dialog last saw it. */
const useBookNow = (id: string) =>
  useQuery({
    queryKey: [...qk.book(id), 'merge'],
    queryFn: () => api.book(id),
    retry: false,
    gcTime: 0,
  });

function MergeDialog({
  fromId,
  intoId,
  busy,
  problem,
  share,
  onShare,
  onMerge,
  onClose,
}: {
  fromId: string;
  intoId: string;
  busy: boolean;
  problem: string | undefined;
  share: boolean;
  onShare: (share: boolean) => void;
  onMerge: () => void;
  onClose: () => void;
}) {
  // What it says about who will see the book comes from these, so both are read again.
  const from = useBookNow(fromId);
  const into = useBookNow(intoId);
  const home = useQuery(libraryHomeOptions);
  const both = from.data && into.data ? { from: from.data, into: into.data } : undefined;
  return (
    <Dialog
      open
      title="Merge these two books?"
      onClose={onClose}
      width={600}
      footer={
        <>
          <span className="flex-1" />
          <button type="button" className="btn" onClick={onClose} data-autofocus>
            Cancel
          </button>
          <button
            type="button"
            className="btn btn-primary"
            onClick={onMerge}
            disabled={!both || from.isFetching || into.isFetching || busy}
          >
            Merge
          </button>
        </>
      }
    >
      {both ? (
        <div className="flex flex-col gap-4">
          <div className="grid grid-cols-2 gap-4">
            <MergeSide book={both.into} role="Stays" />
            <MergeSide book={both.from} role="Goes into it" />
          </div>
          <p className="text-body">
            Files, reading places, flashcards and notes come together in the book that stays, which
            keeps its title, author and cover. Shelves that had the other book have this one
            instead.
          </p>
          {(home.data?.hasOtherPeople !== false || both.from.shared || both.into.shared) && (
            <p className="text-body" data-testid="merge-sharing">
              {movedSharing([both.from], both.into) ? (
                <MovedSharing from={[both.from]} into={both.into} share={share} onShare={onShare} />
              ) : both.into.shared ? (
                'Everyone here sees both now, and will see the one.'
              ) : (
                'Only you see both now, and that stays so.'
              )}
            </p>
          )}
          <p className="text-body">
            There is no undo. A file can be made its own book again, but shelves, sharing and
            flashcards don’t go back with it.
          </p>
          <p className="text-body">
            {both.from.readAlong || both.into.readAlong
              ? 'The read-along you have stays.'
              : 'Merging doesn’t make a read-along.'}
          </p>
          {problem && (
            <p className="text-body text-warning" role="alert">
              {problem}
            </p>
          )}
        </div>
      ) : from.isError || into.isError ? (
        <p className="text-body" role="alert">
          One of the two books couldn’t be loaded. {errorMessage(from.error ?? into.error)}
        </p>
      ) : (
        <PageLoading />
      )}
    </Dialog>
  );
}

/** What tells two copies of a file apart, said the same way of both. */
function copyLine(e: Edition): string {
  const parts = [
    `${e.files[0]?.name ?? editionName(e)} (${bytes(e.sizeBytes)})`,
    e.addedAt && `added ${dateAndTime(e.addedAt)}`,
    e.progress && `you’re ${pct(e.progress.fraction)}% in`,
  ];
  return parts.filter(Boolean).join(', ');
}

/** Asks before the second copy of a file is deleted, naming it and the one that stays. */
function RemoveCopyDialog({
  bookId,
  editionId,
  busy,
  problem,
  onRemove,
  onClose,
}: {
  bookId: string;
  editionId: string;
  busy: boolean;
  problem: string | undefined;
  onRemove: (mark: string) => void;
  onClose: () => void;
}) {
  const preview = useQuery(removalPreview(editionId));
  // Read after the question, so that whatever changes from here on changes the mark too, and the server says so.
  const book = useQuery({
    queryKey: [...qk.book(bookId), 'copies', preview.data?.mark],
    queryFn: () => api.book(bookId),
    enabled: !!preview.data,
    retry: false,
    gcTime: 0,
  });
  const copy = book.data?.editions.find((e) => e.id === editionId);
  // The copy that stays is of the same kind and format, and came with the book.
  const stays =
    book.data?.editions.filter(
      (e) =>
        copy &&
        e.id !== copy.id &&
        e.kind === copy.kind &&
        e.format === copy.format &&
        !e.extent &&
        !e.addedBy &&
        !e.yours,
    ) ?? [];
  const gone = preview.error instanceof ApiError && preview.error.status === 404;
  return (
    <RemoveEditionDialog
      editionId={editionId}
      title="Remove this copy?"
      keep="Cancel"
      remove="Remove this copy"
      unavailable={
        gone || (book.data && !copy)
          ? 'That copy isn’t in this book any more.'
          : book.data && !stays.length
            ? 'The other copy isn’t in this book any more, so there is no second copy to remove.'
            : book.isError
              ? `The book couldn’t be loaded. ${errorMessage(book.error)}`
              : undefined
      }
      busy={busy || !book.data || book.isFetching}
      problem={problem}
      onRemove={onRemove}
      onClose={onClose}
    >
      {copy && (
        <div className="flex flex-col gap-1 break-words">
          <p className="text-body">This copy: {copyLine(copy)}.</p>
          {stays.map((e) => (
            <p key={e.id} className="text-body font-medium">
              The other copy stays: {copyLine(e)}.
            </p>
          ))}
        </div>
      )}
    </RemoveEditionDialog>
  );
}

function MergeSide({ book, role }: { book: BookDetail; role: string }) {
  return (
    <section className="flex min-w-0 flex-col gap-2" aria-label={`${role}: ${book.title}`}>
      <p className="group-label">{role}</p>
      <Cover book={book} hug className="w-14 self-start sm:w-20" />
      <div>
        <p className="text-body font-medium break-words">{book.title}</p>
        <p className="text-caption break-words text-text-muted">{authorLine(book.authors)}</p>
      </div>
      <ul className="flex flex-col gap-1 text-caption text-text-muted" aria-label="Files">
        {book.editions.map((e) => (
          <li key={e.id} className="break-words">
            {e.kind === 'audiobook' ? 'Audiobook · ' : ''}
            {editionName(e)} · {bytes(e.sizeBytes)}
          </li>
        ))}
      </ul>
    </section>
  );
}

function AddSourceDialog({
  people,
  open,
  onClose,
  onAdded,
}: {
  people: PersonOnServer[];
  open: boolean;
  onClose: () => void;
  onAdded: (s: Source) => void;
}) {
  const [path, setPath] = useState('');
  const [label, setLabel] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const [person, setPerson] = useState('');
  const qc = useQueryClient();
  useEffect(() => {
    if (open) {
      setPerson('');
      setPath('');
      setLabel('');
      setErr(null);
    }
  }, [open]);
  const browse = useQuery({
    queryKey: ['sources', 'browse', path],
    queryFn: () => api.browseSources(path || undefined),
    enabled: open,
  });
  const add = useMutation({
    mutationFn: () =>
      api.addSource({
        path: path || '.',
        label: label.trim() || undefined,
        ...(person ? { personId: person } : {}),
      }),
    onSuccess: (s) => {
      void qc.invalidateQueries({ queryKey: qk.sources });
      void qc.invalidateQueries({ queryKey: qk.jobs });
      onAdded(s);
    },
    onError: (e) =>
      setErr(
        e instanceof ApiError && e.code === 'already_exists'
          ? 'Carrel already watches this folder.'
          : errorMessage(e),
      ),
  });
  const segs = path ? path.split('/').filter(Boolean) : [];
  const base = (p: string) => p.split('/').filter(Boolean).pop() ?? p;
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Add a folder"
      width={560}
      footer={
        <>
          <span className="flex-1" />
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => add.mutate()}
            disabled={add.isPending}
          >
            Watch this folder
          </button>
        </>
      }
    >
      <p className="text-caption text-text-muted">
        Pick a folder inside your server’s sources folder. Carrel copies new books into{' '}
        {people.length > 1 ? 'the library you choose' : 'your library'} and leaves the originals
        alone.
      </p>
      <nav className="mt-4 flex flex-wrap items-center gap-1 text-caption" aria-label="Folder path">
        <button
          type="button"
          className="rounded-[4px] px-1.5 py-0.5 hover:bg-surface-2"
          onClick={() => (setPath(''), setErr(null))}
        >
          Sources folder
        </button>
        {segs.map((s, i) => (
          <span key={i} className="flex items-center gap-1">
            <ChevronRight size={14} className="text-text-muted" />
            <button
              type="button"
              className="rounded-[4px] px-1.5 py-0.5 hover:bg-surface-2"
              onClick={() => (setPath(segs.slice(0, i + 1).join('/')), setErr(null))}
            >
              {s}
            </button>
          </span>
        ))}
      </nav>
      <div className="mt-2 max-h-[40vh] min-h-[120px] overflow-y-auto rounded-[12px] border border-border">
        {browse.isPending ? (
          <div className="flex h-[120px] items-center justify-center text-text-muted">
            <Spinner />
          </div>
        ) : browse.isError ? (
          <p className="p-4 text-caption text-danger">{errorMessage(browse.error)}</p>
        ) : browse.data?.dirs.length ? (
          <ul>
            {browse.data.dirs.map((d) => (
              <li key={d}>
                <button
                  type="button"
                  className="flex min-h-12 w-full items-center gap-3 px-4 text-left hover:bg-surface-2"
                  onClick={() => (setPath(d.replace(/^\.\/?/, '')), setErr(null))}
                >
                  <Folder size={20} strokeWidth={1.75} className="text-text-muted" />
                  <span className="min-w-0 flex-1 truncate">{base(d)}</span>
                  <ChevronRight size={18} className="text-text-muted" />
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="flex h-[120px] items-center justify-center gap-2 text-caption text-text-muted">
            <FolderOpen size={18} /> No folders inside this one.
          </p>
        )}
      </div>
      <div className="field mt-4">
        <label htmlFor="src-label">Name</label>
        <input
          id="src-label"
          className="input"
          placeholder={segs.length ? segs[segs.length - 1] : 'Sources'}
          value={label}
          onChange={(e) => setLabel(e.target.value)}
        />
      </div>
      {people.length > 1 && (
        <div className="field mt-4">
          <label htmlFor="src-person">Whose library its books go to</label>
          <select
            id="src-person"
            className="input"
            value={person}
            onChange={(e) => setPerson(e.target.value)}
          >
            {people.map((p) => (
              <option key={p.id} value={p.role === 'owner' ? '' : p.id}>
                {p.role === 'owner' ? `${p.name} (you)` : p.name}
              </option>
            ))}
          </select>
        </div>
      )}
      {err && (
        <p className="err mt-3" role="alert">
          {err}
        </p>
      )}
    </Dialog>
  );
}
