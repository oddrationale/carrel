import { useMemo, useState } from 'react';
import { Link, useNavigate, useParams, useRouter } from '@tanstack/react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  BookOpen,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Download,
  Ellipsis,
  FileText,
  Headphones,
  Layers,
  LibraryBig,
  Pencil,
  Plus,
  Quote,
  RefreshCw,
  Server,
  AudioLines,
  Trash2,
  X,
} from 'lucide-react';
import type { BookDetail, Edition } from '@carrel/shared';
import { api, ApiError, errorMessage, qk } from '../lib/api';
import { Cover } from '../components/Cover';
import { MenuButton } from '../components/Menu';
import { Dialog } from '../components/Dialog';
import { useSnack } from '../components/Snackbar';
import { EmptyState, PageLoading, ProgressBar } from '../components/ui';
import { PauseGlyph, PlayGlyph } from '../components/icons';
import { audio, chapterInfo, useAudio } from '../audio/engine';
import { authorLine, bytes, clock, left, pct, plural } from '../lib/format';
import { NewShelfDialog } from './library';
import { activeNarration, MakeAudiobookDialog, NarrationJobCard } from '../components/Narration';

function stripHtml(s: string): string {
  const doc = new DOMParser().parseFromString(s, 'text/html');
  return (doc.body.textContent ?? '').replace(/\s+\n/g, '\n').trim();
}

const FORMAT_LABEL: Record<string, string> = {
  epub: 'EPUB',
  pdf: 'PDF',
  m4b: 'M4B',
  mp3: 'MP3',
  m4a: 'M4A',
  kfx: 'KFX',
  other: 'File',
};

export function BookPage() {
  const { bookId } = useParams({ from: '/authed/shell/books/$bookId' });
  const book = useQuery({ queryKey: qk.book(bookId), queryFn: () => api.book(bookId) });
  const router = useRouter();

  if (book.isPending) return <PageLoading />;
  if (book.isError) {
    const nf = book.error instanceof ApiError && book.error.status === 404;
    return (
      <EmptyState
        title={nf ? 'This book isn’t in your library' : 'This book couldn’t be loaded'}
        action={
          <Link to="/" search={{}} className="btn btn-primary">
            Go to Library
          </Link>
        }
      >
        {nf ? 'It may have been deleted.' : errorMessage(book.error)}
      </EmptyState>
    );
  }
  return (
    <BookView
      book={book.data}
      onBack={() =>
        window.history.length > 1 ? router.history.back() : router.navigate({ to: '/', search: {} })
      }
    />
  );
}

/**
 * The audiobook the book page plays: the one already in the player if it is this book's, else a recorded
 * (not AI-narrated) one, else the read-along narration. Read-along switches the player to the narrated one.
 */
export function pickAudiobook(book: BookDetail, loadedId: string | null): Edition | undefined {
  const all = book.editions.filter((e) => e.kind === 'audiobook');
  return (
    all.find((e) => e.id === loadedId) ??
    all.find((e) => !e.narration) ??
    all.find((e) => e.id === book.readAlong?.audioEditionId) ??
    all[0]
  );
}

function BookView({ book, onBack }: { book: BookDetail; onBack: () => void }) {
  const a = useAudio();
  const settings = useQuery({ queryKey: qk.settings, queryFn: api.settings });
  const ebook = book.editions.find((e) => e.kind === 'ebook' && e.format === 'epub');
  const audiobook = pickAudiobook(book, a.editionId);
  const totalSize = book.editions.reduce((s, e) => s + e.sizeBytes, 0);
  const [dialog, setDialog] = useState<null | 'edit' | 'delete' | 'shelf' | 'narrate'>(null);
  const job = activeNarration(book);
  const canNarrate = !!settings.data?.aiEnabled && !!ebook;
  const description = useMemo(
    () => (book.description ? stripHtml(book.description) : ''),
    [book.description],
  );

  return (
    <article className="mx-auto flex max-w-[1040px] flex-col gap-6" aria-labelledby="book-title">
      <div className="-mx-2 -mt-2 flex items-center justify-between lg:-mt-4">
        <button type="button" className="iconbtn" onClick={onBack} aria-label="Back">
          <ChevronLeft size={24} />
        </button>
        <MenuButton label="More actions" icon={<Ellipsis size={24} />}>
          {(close) => (
            <>
              <button role="menuitem" type="button" onClick={() => (close(), setDialog('shelf'))}>
                <LibraryBig size={20} strokeWidth={1.75} /> Add to shelf
              </button>
              <button role="menuitem" type="button" onClick={() => (close(), setDialog('edit'))}>
                <Pencil size={20} strokeWidth={1.75} /> Edit details
              </button>
              {(canNarrate || job) && <div className="divider !my-1" />}
              {job ? (
                <button
                  role="menuitem"
                  type="button"
                  className="!min-h-16 !items-start !py-3"
                  onClick={() => {
                    close();
                    document
                      .querySelector<HTMLElement>('[data-testid="job-card"]')
                      ?.scrollIntoView({ block: 'center', behavior: 'smooth' });
                  }}
                >
                  <AudioLines
                    size={20}
                    strokeWidth={1.75}
                    className="mt-0.5 flex-none text-primary"
                  />
                  <span className="flex w-[232px] flex-col">
                    <span>Making a new audiobook</span>
                    <span className="text-caption text-text-muted">
                      {job.status === 'paused'
                        ? 'Paused. Waiting for you to approve more.'
                        : `${pct(job.progress ?? 0)}% · see the card on this page`}
                    </span>
                  </span>
                </button>
              ) : canNarrate ? (
                <button
                  role="menuitem"
                  type="button"
                  className="!min-h-16 !items-start !py-3"
                  onClick={() => (close(), setDialog('narrate'))}
                  data-testid="make-audiobook"
                >
                  <AudioLines size={20} strokeWidth={1.75} className="mt-0.5 flex-none" />
                  <span className="flex w-[232px] flex-col">
                    <span>Make a new audiobook</span>
                    <span className="text-caption text-text-muted">
                      From the ebook, in a voice you choose. You approve the cost first.
                    </span>
                  </span>
                </button>
              ) : null}
              <div className="divider !my-1" />
              <button
                role="menuitem"
                type="button"
                className="danger"
                onClick={() => (close(), setDialog('delete'))}
              >
                <Trash2 size={20} strokeWidth={1.75} /> Move to trash
              </button>
            </>
          )}
        </MenuButton>
      </div>

      <div className="grid grid-cols-[112px_minmax(0,1fr)] gap-x-5 gap-y-6 md:grid-cols-[220px_minmax(0,1fr)] md:gap-x-12">
        <Cover book={book} className="w-full self-start md:row-span-3" />
        <div className="flex min-w-0 flex-col gap-3 self-center md:self-start md:pt-2">
          <div>
            <h1
              id="book-title"
              className="text-title md:text-display"
              style={{ textWrap: 'balance' }}
            >
              {book.title}
            </h1>
            <p className="mt-1 text-body text-text-muted md:text-[18px] md:leading-7">
              {book.authors.length
                ? book.authors.map((a, i) => (
                    <span key={a.id}>
                      {i > 0 && ', '}
                      <Link
                        to="/"
                        search={{ author: a.id }}
                        className="hover:text-text hover:underline"
                      >
                        {a.name}
                      </Link>
                    </span>
                  ))
                : 'Unknown author'}
              {book.year ? ` · ${book.year}` : ''}
            </p>
            {book.series && (
              <p className="mt-1 text-caption text-text-muted">
                {book.series.name}
                {book.series.index != null ? `, book ${book.series.index}` : ''}
              </p>
            )}
          </div>
          <div className="flex flex-wrap gap-x-4 gap-y-1 text-caption text-text-muted">
            {book.hasEbook && (
              <span className="inline-flex items-center gap-1.5">
                <BookOpen size={18} strokeWidth={1.75} /> Ebook
              </span>
            )}
            {book.hasAudiobook && (
              <span className="inline-flex items-center gap-1.5">
                <Headphones size={18} strokeWidth={1.75} /> Audiobook
              </span>
            )}
            {book.readAlong && (
              <span className="inline-flex items-center gap-1.5" data-testid="read-along-ready">
                <RefreshCw size={17} strokeWidth={1.75} /> Read-along ready
              </span>
            )}
          </div>
          <p className="hidden items-center gap-1.5 text-caption text-text-muted sm:flex">
            <Server size={18} strokeWidth={1.75} className="text-primary" /> Streams from your
            server · {bytes(totalSize)}
          </p>
        </div>

        <div className="col-span-2 flex flex-col gap-4 md:col-span-1 md:col-start-2">
          <Actions book={book} ebook={ebook} audiobook={audiobook} />
          {book.jump && <JumpPrompt book={book} ebook={ebook} audiobook={audiobook} />}
          {ebook && <ReadingLine book={book} />}
          {audiobook && <AudiobookRow book={book} edition={audiobook} />}
          {job && <NarrationJobCard key={job.id} book={book} job={job} />}
        </div>

        <div className="col-span-2 flex flex-col gap-8 md:col-span-1 md:col-start-2">
          {description && (
            <section aria-labelledby="about-h">
              <h2 id="about-h" className="text-heading">
                About
              </h2>
              <p className="mt-2 max-w-[65ch] whitespace-pre-line text-body text-text-muted">
                {description}
              </p>
            </section>
          )}
          <div className="flex flex-col">
            <div className="divider !mt-0" />
            <NotesRow />
            <Link
              to="/study/decks/$deckId"
              params={{ deckId: book.deck.id }}
              className="row -mx-4 !w-auto"
              data-testid="flashcards-row"
            >
              <span className="lead">
                <Layers size={22} strokeWidth={1.75} />
              </span>
              <span className="grow text-body">Flashcards</span>
              <span className="trail">
                {book.deck.total === 0
                  ? 'No cards yet'
                  : book.deck.due > 0
                    ? `${book.deck.due} due`
                    : plural(book.deck.total, 'card')}
                <ChevronRight size={20} />
              </span>
            </Link>
          </div>
          <FormatsSection book={book} />
          {book.shelves.length > 0 && (
            <section aria-labelledby="shelves-h" className="flex flex-col gap-2">
              <h2 id="shelves-h" className="text-heading">
                On shelves
              </h2>
              <div className="flex flex-wrap gap-2">
                {book.shelves.map((s) => (
                  <Link key={s.id} to="/" search={{ shelf: s.id }} className="chip">
                    {s.name}
                  </Link>
                ))}
              </div>
            </section>
          )}
        </div>
      </div>

      <EditDetailsDialog book={book} open={dialog === 'edit'} onClose={() => setDialog(null)} />
      <DeleteDialog book={book} open={dialog === 'delete'} onClose={() => setDialog(null)} />
      <ShelfDialog book={book} open={dialog === 'shelf'} onClose={() => setDialog(null)} />
      {ebook && (
        <MakeAudiobookDialog
          book={book}
          ebook={ebook}
          open={dialog === 'narrate'}
          onClose={() => setDialog(null)}
        />
      )}
    </article>
  );
}

function Actions({
  book,
  ebook,
  audiobook,
}: {
  book: BookDetail;
  ebook?: Edition;
  audiobook?: Edition;
}) {
  const a = useAudio();
  const thisPlaying = !!audiobook && a.editionId === audiobook.id && a.playing;
  const say = useSnack();
  if (!ebook && !audiobook) {
    return (
      <p className="text-caption text-text-muted">
        There’s nothing Carrel can open in this book yet. See Formats below.
      </p>
    );
  }
  return (
    <div className="flex flex-wrap gap-3">
      {ebook && (
        <Link
          to="/read/$editionId"
          params={{ editionId: ebook.id }}
          className="btn btn-primary min-w-[148px] flex-1 sm:flex-none"
          data-testid="read-btn"
        >
          <BookOpen size={22} strokeWidth={1.75} /> Read
        </Link>
      )}
      {audiobook && (
        <button
          type="button"
          className={`btn min-w-[148px] flex-1 sm:flex-none ${ebook ? '' : 'btn-primary'}`}
          data-testid="listen-btn"
          onClick={() => {
            if (a.editionId === audiobook.id) audio.toggle();
            else
              audio
                .load(audiobook.id, { autoplay: true, book })
                .catch((e) => say(errorMessage(e, 'The audiobook couldn’t be loaded.')));
          }}
        >
          {thisPlaying ? <PauseGlyph size={20} /> : <Headphones size={22} strokeWidth={1.75} />}
          {thisPlaying ? 'Pause' : 'Listen'}
        </button>
      )}
    </div>
  );
}

function ReadingLine({ book }: { book: BookDetail }) {
  const r = book.reading;
  if (!r) return <p className="text-caption text-text-muted">Not started</p>;
  return (
    <div className="flex flex-col gap-2">
      <ProgressBar fraction={r.fraction} label="Reading progress" />
      <p className="text-caption text-text-muted" data-testid="reading-line">
        Read {pct(r.fraction)}%{r.label ? ` · ${r.label}` : ''}
      </p>
    </div>
  );
}

function AudiobookRow({ book, edition }: { book: BookDetail; edition: Edition }) {
  const a = useAudio();
  const info = useQuery({
    queryKey: qk.audio(edition.id),
    queryFn: () => api.audio(edition.id),
    staleTime: 5 * 60_000,
  });
  const isThis = a.editionId === edition.id;
  let title = 'Audiobook';
  let sub = edition.durationMs ? `${left(edition.durationMs)} · not started` : 'Not started';
  if (isThis && a.chapters.length) {
    const c = chapterInfo(a);
    title = `Audiobook · ${c.chapter?.title ?? ''}`;
    sub = a.playing
      ? `Now playing · ${left(c.leftInChapterMs)} left`
      : `Paused · ${left(c.leftInChapterMs)} left in chapter`;
  } else if (book.listening && info.data) {
    const ms = book.listening.locator.audioMs ?? 0;
    const ch =
      [...info.data.chapters].reverse().find((c) => ms >= c.startMs) ?? info.data.chapters[0];
    if (ch) {
      title = `Audiobook · ${ch.title}`;
      sub = `Listened to ${clock(ms - ch.startMs)} of ${clock(ch.endMs - ch.startMs)}`;
    }
  } else if (book.listening) {
    title = `Audiobook · ${book.listening.label}`;
    sub = `${pct(book.listening.fraction)}% listened`;
  }
  return (
    <Link
      to="/listen/$editionId"
      params={{ editionId: edition.id }}
      className="row row-tall -mx-4 !w-auto"
      data-testid="audiobook-row"
    >
      <span className="lead text-primary">
        {isThis && a.playing ? (
          <PlayGlyph size={22} />
        ) : (
          <Headphones size={24} strokeWidth={1.75} />
        )}
      </span>
      <span className="grow">
        <span className="truncate text-body">{title}</span>
        <span className="truncate text-caption text-text-muted">{sub}</span>
      </span>
      <ChevronRight size={20} className="text-text-muted" />
    </Link>
  );
}

function JumpPrompt({
  book,
  ebook,
  audiobook,
}: {
  book: BookDetail;
  ebook?: Edition;
  audiobook?: Edition;
}) {
  const jump = book.jump!;
  const key = `carrel.jump.${book.id}.${jump.from}.${jump.label}`;
  const [hidden, setHidden] = useState(() => sessionStorage.getItem(key) === '1');
  const navigate = useNavigate();
  const say = useSnack();
  if (hidden) return null;
  const dismiss = () => {
    sessionStorage.setItem(key, '1');
    setHidden(true);
  };
  const go = async () => {
    dismiss();
    if (jump.to === 'ebook' && ebook) {
      await navigate({
        to: '/read/$editionId',
        params: { editionId: ebook.id },
        search: { href: jump.locator.href, fraction: jump.locator.fraction, cfi: jump.locator.cfi },
      });
    } else if (jump.to === 'audiobook' && audiobook) {
      try {
        await audio.load(audiobook.id, {
          startMs: jump.locator.audioMs ?? 0,
          autoplay: false,
          book,
        });
        if (audio.getSnapshot().editionId === audiobook.id) audio.seek(jump.locator.audioMs ?? 0);
        await navigate({ to: '/listen/$editionId', params: { editionId: audiobook.id } });
      } catch (e) {
        say(errorMessage(e));
      }
    }
  };
  const text =
    jump.from === 'audiobook'
      ? 'You listened further in the audiobook'
      : 'You read further in the ebook';
  return (
    <div
      className="tonal-card flex items-center gap-2 py-2 pr-2 pl-4"
      role="region"
      aria-label="Jump to your other place"
      data-testid="jump-prompt"
    >
      <p className="min-w-0 flex-1 text-caption">
        <span className="font-medium">{text}</span>
        <span className="text-text-muted"> · {jump.label}</span>
      </p>
      <button type="button" className="btn btn-sm btn-text" onClick={go}>
        Jump there
      </button>
      <button type="button" className="iconbtn iconbtn-sm" aria-label="Dismiss" onClick={dismiss}>
        <X size={18} />
      </button>
    </div>
  );
}

function NotesRow() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        className="row -mx-4 !w-auto"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
      >
        <span className="lead">
          <Quote size={22} strokeWidth={1.75} />
        </span>
        <span className="grow text-body">Notes and highlights</span>
        <span className="trail">
          None yet
          <ChevronDown size={20} className={`transition-transform ${open ? 'rotate-180' : ''}`} />
        </span>
      </button>
      {open && (
        <p className="mb-2 ml-10 rounded-[12px] bg-surface-2 px-4 py-3 text-caption text-text-muted">
          Highlights and notes you make while reading will collect here, with a link back to each
          place in the book.
        </p>
      )}
    </>
  );
}

function FormatsSection({ book }: { book: BookDetail }) {
  return (
    <section aria-labelledby="formats-h" className="flex flex-col gap-2">
      <h2 id="formats-h" className="text-heading">
        Formats
      </h2>
      <div className="card divide-y divide-border">
        {book.editions.map((e) => (
          <EditionFormat key={e.id} edition={e} />
        ))}
      </div>
    </section>
  );
}

function EditionFormat({ edition }: { edition: Edition }) {
  const [open, setOpen] = useState(false);
  const multi = edition.files.length > 1;
  const label = FORMAT_LABEL[edition.format] ?? edition.format.toUpperCase();
  const kind =
    edition.kind === 'audiobook'
      ? 'Audiobook'
      : edition.format === 'pdf'
        ? 'PDF document'
        : 'Ebook';
  const parts = [
    edition.narration
      ? edition.title
      : multi
        ? plural(edition.files.length, 'file')
        : edition.files[0]?.name,
    bytes(edition.sizeBytes),
    edition.durationMs ? left(edition.durationMs) : undefined,
    edition.pageCount ? plural(edition.pageCount, 'page') : undefined,
    edition.narrators.length && !edition.narration
      ? `Read by ${edition.narrators.join(', ')}`
      : undefined,
  ].filter(Boolean);
  const note =
    edition.format === 'epub'
      ? 'Carrel opens this one.'
      : edition.format === 'pdf'
        ? 'Download to read; there’s no PDF reader yet.'
        : undefined;
  return (
    <div>
      <div className="flex items-center gap-4 px-4 py-3">
        <span className="flex h-10 w-10 flex-none items-center justify-center rounded-[10px] bg-surface-2 text-text-muted">
          {edition.kind === 'audiobook' ? (
            <Headphones size={20} strokeWidth={1.75} />
          ) : (
            <FileText size={20} strokeWidth={1.75} />
          )}
        </span>
        <div className="min-w-0 flex-1">
          <p className="text-body">
            {label} <span className="text-text-muted">· {kind}</span>
          </p>
          <p className="truncate text-caption text-text-muted" title={parts.join(' · ')}>
            {parts.join(' · ')}
          </p>
          {note && <p className="text-caption text-text-muted">{note}</p>}
        </div>
        {multi ? (
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => setOpen((o) => !o)}
            aria-expanded={open}
          >
            {open ? 'Hide files' : 'Show files'}
          </button>
        ) : edition.files[0] ? (
          <a
            className="btn btn-sm"
            href={edition.files[0].url}
            download={edition.files[0].name}
            aria-label={`Download ${label}, ${bytes(edition.sizeBytes)}`}
          >
            <Download size={18} /> Download
          </a>
        ) : null}
      </div>
      {multi && open && (
        <ul className="border-t border-border bg-surface-2/50 py-1">
          {edition.files.map((f) => (
            <li key={f.id} className="flex items-center gap-3 py-1 pr-2 pl-[72px]">
              <span className="min-w-0 flex-1 truncate text-caption">{f.name}</span>
              <span className="tabular text-time text-text-muted">{bytes(f.sizeBytes)}</span>
              <a
                className="iconbtn iconbtn-sm"
                href={f.url}
                download={f.name}
                aria-label={`Download ${f.name}`}
              >
                <Download size={18} />
              </a>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

// ------------------------------------------------------------------------------------- dialogs
function EditDetailsDialog({
  book,
  open,
  onClose,
}: {
  book: BookDetail;
  open: boolean;
  onClose: () => void;
}) {
  const [title, setTitle] = useState(book.title);
  const [authors, setAuthors] = useState(book.authors.map((a) => a.name).join(', '));
  const [year, setYear] = useState(book.year ? String(book.year) : '');
  const [description, setDescription] = useState(
    book.description ? stripHtml(book.description) : '',
  );
  const [errors, setErrors] = useState<{ title?: string; year?: string; form?: string }>({});
  const qc = useQueryClient();
  const say = useSnack();
  const save = useMutation({
    mutationFn: () =>
      api.updateBook(book.id, {
        title: title.trim(),
        authors: authors
          .split(/[,;\n]/)
          .map((s) => s.trim())
          .filter(Boolean),
        year: year.trim() ? Number(year) : null,
        description: description.trim() || null,
      }),
    onSuccess: (b) => {
      qc.setQueryData(qk.book(book.id), b);
      void qc.invalidateQueries({ queryKey: ['library'] });
      onClose();
      say('Details saved.');
    },
    onError: (e) => setErrors({ form: errorMessage(e) }),
  });
  const reset = () => {
    setTitle(book.title);
    setAuthors(book.authors.map((a) => a.name).join(', '));
    setYear(book.year ? String(book.year) : '');
    setDescription(book.description ? stripHtml(book.description) : '');
    setErrors({});
  };
  return (
    <Dialog
      open={open}
      onClose={() => (onClose(), reset())}
      title="Edit details"
      width={600}
      footer={
        <>
          <span className="flex-1" />
          <button type="button" className="btn" onClick={() => (onClose(), reset())}>
            Cancel
          </button>
          <button
            type="submit"
            form="edit-book"
            className="btn btn-primary"
            disabled={save.isPending}
          >
            Save
          </button>
        </>
      }
    >
      <form
        id="edit-book"
        className="flex flex-col gap-4"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          const errs: typeof errors = {};
          if (!title.trim()) errs.title = 'Add a title.';
          if (year.trim() && !/^-?\d{1,4}$/.test(year.trim())) errs.year = 'Use a year like 1865.';
          setErrors(errs);
          if (!Object.keys(errs).length) save.mutate();
        }}
      >
        <div className="field">
          <label htmlFor="ed-title">Title</label>
          <input
            id="ed-title"
            className="input"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            aria-invalid={!!errors.title}
          />
          {errors.title && <p className="err">{errors.title}</p>}
        </div>
        <div className="field">
          <label htmlFor="ed-authors">Authors</label>
          <input
            id="ed-authors"
            className="input"
            value={authors}
            onChange={(e) => setAuthors(e.target.value)}
            aria-describedby="ed-authors-hint"
          />
          <p id="ed-authors-hint" className="text-caption text-text-muted">
            Separate several authors with commas.
          </p>
        </div>
        <div className="field">
          <label htmlFor="ed-year">Year</label>
          <input
            id="ed-year"
            className="input max-w-[160px]"
            inputMode="numeric"
            value={year}
            onChange={(e) => setYear(e.target.value)}
            aria-invalid={!!errors.year}
          />
          {errors.year && <p className="err">{errors.year}</p>}
        </div>
        <div className="field">
          <label htmlFor="ed-desc">About</label>
          <textarea
            id="ed-desc"
            className="textarea"
            rows={5}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
          />
        </div>
        {errors.form && <p className="err">{errors.form}</p>}
      </form>
    </Dialog>
  );
}

function DeleteDialog({
  book,
  open,
  onClose,
}: {
  book: BookDetail;
  open: boolean;
  onClose: () => void;
}) {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const say = useSnack();
  const del = useMutation({
    mutationFn: () => api.deleteBook(book.id),
    onSuccess: async () => {
      if (book.editions.some((e) => e.id === audio.getSnapshot().editionId)) audio.close();
      onClose();
      qc.removeQueries({ queryKey: qk.book(book.id) });
      void qc.invalidateQueries({ queryKey: ['library'] });
      void qc.invalidateQueries({ queryKey: ['study'] });
      await navigate({ to: '/', search: {} });
      say(`Moved “${book.title}” to the trash.`, 'Undo', () => {
        void api
          .restoreBook(book.id)
          .then(() => {
            void qc.invalidateQueries({ queryKey: ['library'] });
            void qc.invalidateQueries({ queryKey: ['study'] });
            say(`Put “${book.title}” back.`);
          })
          .catch((e: unknown) => say(errorMessage(e)));
      });
    },
    onError: (e) => say(errorMessage(e)),
  });
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Move to trash?"
      footer={
        <>
          <span className="flex-1" />
          <button type="button" className="btn btn-primary" onClick={onClose} data-autofocus>
            Keep it
          </button>
          <button
            type="button"
            className="btn btn-danger-outline"
            onClick={() => del.mutate()}
            disabled={del.isPending}
          >
            Move to trash
          </button>
        </>
      }
    >
      <p className="text-body">
        “{book.title}” by {authorLine(book.authors)} leaves your library. It waits in the trash with
        its reading and listening places, flashcards and shelves, so you can put it back.
      </p>
      <p className="mt-3 text-caption text-text-muted">
        Find it in Settings → Trash. The original files in your sources aren’t touched.
      </p>
    </Dialog>
  );
}

function ShelfDialog({
  book,
  open,
  onClose,
}: {
  book: BookDetail;
  open: boolean;
  onClose: () => void;
}) {
  const shelves = useQuery({ queryKey: qk.shelves, queryFn: api.shelves, enabled: open });
  const qc = useQueryClient();
  const say = useSnack();
  const [creating, setCreating] = useState(false);
  const on = new Set(book.shelves.map((s) => s.id));
  const toggle = useMutation({
    mutationFn: async ({ id, add }: { id: string; add: boolean }) =>
      add ? api.addToShelf(id, book.id) : api.removeFromShelf(id, book.id),
    onSuccess: (_r, v) => {
      void qc.invalidateQueries({ queryKey: ['library'] });
      const name = shelves.data?.items.find((s) => s.id === v.id)?.name ?? 'the shelf';
      say(v.add ? `Added to ${name}.` : `Removed from ${name}.`);
    },
    onError: (e) => say(errorMessage(e)),
  });
  return (
    <>
      <Dialog open={open && !creating} onClose={onClose} title="Add to shelf" closeButton>
        <div className="-mx-6 flex flex-col">
          {shelves.data?.items.map((s) => {
            const checked = on.has(s.id);
            return (
              <button
                key={s.id}
                type="button"
                role="menuitemcheckbox"
                aria-checked={checked}
                className="row !rounded-none !px-6"
                onClick={() => toggle.mutate({ id: s.id, add: !checked })}
              >
                <span className="grow truncate text-body">{s.name}</span>
                <span
                  className={`flex h-6 w-6 items-center justify-center rounded-md border-2 ${checked ? 'border-primary-fill bg-primary-fill text-on-primary-fill' : 'border-outline'}`}
                >
                  {checked && <Check size={16} strokeWidth={3} />}
                </span>
              </button>
            );
          })}
          {shelves.data && !shelves.data.items.length && (
            <p className="px-6 pb-2 text-caption text-text-muted">No shelves yet.</p>
          )}
          <button
            type="button"
            className="row !rounded-none !px-6 text-primary"
            onClick={() => setCreating(true)}
          >
            <Plus size={20} /> <span className="grow text-body">New shelf</span>
          </button>
        </div>
      </Dialog>
      <NewShelfDialog
        open={open && creating}
        onClose={() => setCreating(false)}
        onCreated={(id) => {
          setCreating(false);
          toggle.mutate({ id, add: true });
        }}
      />
    </>
  );
}
