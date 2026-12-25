import { useEffect, useRef, useState } from 'react';
import { Link } from '@tanstack/react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ChevronLeft,
  ChevronRight,
  Ellipsis,
  Folder,
  FolderOpen,
  Plus,
  RefreshCw,
  TriangleAlert,
  Trash2,
} from 'lucide-react';
import { type Job, type PersonOnServer, type Source } from '@carrel/shared';
import { api, ApiError, errorMessage, qk } from '../lib/api';
import { AttentionRow } from '../components/AttentionRow';
import { Cover } from '../components/Cover';
import { Dialog } from '../components/Dialog';
import { MenuButton } from '../components/Menu';
import { SendBooks } from '../components/SendBooks';
import { useSnack } from '../components/Snackbar';
import { PageLoading, ProgressBar, Spinner } from '../components/ui';
import { ago, authorLine, plural } from '../lib/format';
import { useRunsServer } from '../lib/me';

/** Settings → Upload books: files from this device, and for whoever runs the server, the folders it watches. */
export function SourcesPage() {
  const runs = useRunsServer() ?? false;
  const sources = useQuery({ queryKey: qk.sources, queryFn: api.sources, enabled: runs });
  const people = useQuery({ queryKey: qk.people, queryFn: api.people, enabled: runs });
  // (Whose a folder is only matters when there is someone else.)
  const others = (people.data?.people.length ?? 1) > 1;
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
            ? j.error || 'The scan failed. Try again.'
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
      say('Stopped watching the folder.');
    },
    onError: (e) => say(errorMessage(e)),
  });

  if (runs && sources.isPending) return <PageLoading />;
  const list = sources.data ?? [];
  // (Adding what was sent from here is a job too, and doesn't keep anyone from scanning.)
  const scanning = active.some((j) => j.kind === 'scan');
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

      <SendBooks />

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
                  {j.label || (j.kind === 'scan' ? 'Scanning folders…' : 'Importing…')}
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

      <div className="card mt-4 overflow-hidden empty:hidden">
        <AttentionRow />
      </div>

      {runs && (
        <section aria-labelledby="folders-h">
          <h2 id="folders-h" className="group-label">
            Watched folders
          </h2>
          <p className="-mt-1 mb-3 text-caption text-text-muted">
            New books in these folders are added automatically.
            {lastScan ? ` Last scan: ${ago(lastScan)}.` : ''}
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
                    {s.path === '.' ? 'Sources folder' : `/${s.path}`} ·{' '}
                    {plural(s.bookCount, 'book')}
                    {others && s.person && ` for ${s.person.name}`}
                  </p>
                  {s.person?.removed && (
                    <p className="text-caption text-text-muted">
                      Paused. {s.person.name} was removed.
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
                    <Spinner className="!h-4 !w-4" label="" /> Scanning…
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
                          <RefreshCw size={20} strokeWidth={1.75} /> Scan now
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
              <Plus size={18} /> Add folder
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
                    {[
                      b.hasEbook && b.hasAudiobook
                        ? 'Ebook and audiobook'
                        : b.hasAudiobook
                          ? 'Audiobook'
                          : 'Ebook',
                      authorLine(b.authors),
                      ago(b.addedAt),
                    ]
                      .filter(Boolean)
                      .join(' · ')}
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
          say(`Watching ${s.label}.`);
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
              Cancel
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
          New books in <strong className="font-medium">{removing?.label}</strong> will no longer be
          added. Books already in your library stay.
        </p>
      </Dialog>
    </div>
  );
}

function scanSentence(j: Job, folders: number): string {
  if (j.label && !/^scan/i.test(j.label)) {
    const l = j.label.replace(/\.$/, '');
    return /nothing new/i.test(l) ? 'No new books.' : `${l}.`;
  }
  return `Scanned ${plural(folders, 'folder')}.`;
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
          ? 'This folder is already watched.'
          : errorMessage(e),
      ),
  });
  const segs = path ? path.split('/').filter(Boolean) : [];
  const base = (p: string) => p.split('/').filter(Boolean).pop() ?? p;
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Add folder"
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
            Add folder
          </button>
        </>
      }
    >
      <p className="text-caption text-text-muted">
        Carrel copies new books from this folder. The originals stay.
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
            <FolderOpen size={18} /> No subfolders.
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
          <label htmlFor="src-person">Add books to</label>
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
