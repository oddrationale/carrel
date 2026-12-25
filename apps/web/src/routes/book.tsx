import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams, useRouter } from '@tanstack/react-router';
import { useIsMutating, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  BookOpen,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Download,
  Ellipsis,
  Eye,
  EyeOff,
  FileText,
  FolderInput,
  Headphones,
  Layers,
  LibraryBig,
  Lock,
  Pencil,
  Plus,
  Quote,
  RefreshCw,
  Server,
  Trash2,
  Users,
  X,
} from 'lucide-react';
import {
  changedSince,
  changeWhoSees,
  inWords,
  isLastShared,
  LAST_SHARED,
  LAST_SHARED_LEAVES,
  nobodyElseSees,
  NOT_KNOWN,
  showingOne,
  wasRefused,
} from '@carrel/client';
import {
  allShelves,
  canChangeBook,
  canChangeEdition,
  derivedKindLabel,
  derivedSeenBy,
  EDITION_SHARING,
  editionAddedLine,
  editionName,
  editionProvenance,
  editionSeenBy,
  editionSharedLine,
  editionSharing,
  editionSharingDone,
  extentLabel,
  isAiMade,
  isReadableDerived,
  ONLY_YOU,
  othersKeep,
  separateWords,
  sharedLine,
  shelvesFor,
  splitEditions,
  type BookDetail,
  type BookSummary,
  type DerivedItem,
  type Edition,
  type EditionSharing,
  type PreviewResponse,
  type SharedDerivedItem,
} from '@carrel/shared';
import { ShelfChoices } from '../components/ShelfChoices';
import { api, ApiError, errorMessage, qk } from '../lib/api';
import { howSure, useHowSure } from '../lib/how-sure';
import { useShareChoice } from '../lib/share-choice';
import { Cover } from '../components/Cover';
import { AddFileDialog } from '../components/AddFileDialog';
import { BookPicker } from '../components/BookPicker';
import { SharingDialog } from '../components/SharingDialog';
import { ShowFileDialog } from '../components/ShowFileDialog';
import { MenuButton } from '../components/Menu';
import { Dialog } from '../components/Dialog';
import { useSnack } from '../components/Snackbar';
import { EmptyState, PageLoading, ProgressBar, Spinner } from '../components/ui';
import { PlayGlyph } from '../components/icons';
import { audio, chapterInfo, useAudio } from '../audio/engine';
import { authorLine, bytes, left, pct, plural } from '../lib/format';
import { pickEbook, readable } from '../lib/editions';
import { readerRoute } from '../router';
import { SharedMark } from '../components/SharedMark';
import { WhoSees } from '../components/WhoSees';
import { removalError, RemoveEditionDialog } from '../components/RemoveEditionDialog';
import { libraryHomeOptions } from '../lib/library-queries';
import { MovedSharing } from '../components/MovedSharing';
import { ShelfNameDialog } from './library';
import { goesPast } from './notes';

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
  const hasEpub = book.data && !!pickEbook(book.data);
  useEffect(() => {
    if (hasEpub) void readerRoute.options.component?.preload?.();
  }, [hasEpub]);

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
        {nf
          ? 'It may have been deleted, or whoever shared it stopped. Files, notes and cards that you added to a shared book stay yours, in a book of your own.'
          : errorMessage(book.error)}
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
 * The audiobook the book page plays: the one the owner chose, else the one already in the player if it
 * is this book's, else the server's pick (`preferred`), else a recorded one, else the read-along narration.
 * Excerpts and adaptations count only when the book has nothing in full.
 */
export function pickAudiobook(book: BookDetail, loadedId: string | null): Edition | undefined {
  const all = splitEditions(book.editions).book.filter(
    (e) => e.kind === 'audiobook' && e.files.length > 0,
  );
  return (
    all.find((e) => e.preferred) ??
    all.find((e) => e.id === loadedId) ??
    all.find((e) => e.id === book.preferred?.audiobook) ??
    all.find((e) => !e.narration) ??
    all.find((e) => e.id === book.readAlong?.audioEditionId) ??
    all[0]
  );
}

const openable = (e: Edition) => (e.kind === 'ebook' ? readable(e) : e.files.length > 0);

function BookView({ book, onBack }: { book: BookDetail; onBack: () => void }) {
  const a = useAudio();
  const ebook = pickEbook(book);
  const audiobook = pickAudiobook(book, a.editionId);
  const totalSize = book.editions.reduce((s, e) => s + e.sizeBytes, 0);
  const [dialog, setDialog] = useState<null | 'edit' | 'delete' | 'shelf' | 'move' | 'share'>(null);
  const mine = canChangeBook(book);
  const home = useQuery(libraryHomeOptions);
  const sure = useHowSure()(book.id, [book]);
  /** Who sees the book: someone else's is theirs to change, and one's own is as sure as the last answer. */
  const seenBy = book.sharedBy
    ? sharedLine(book)
    : !book.shared && !home.data?.hasOtherPeople
      ? undefined
      : sure === 'now'
        ? book.shared
          ? 'You share this with everyone here'
          : 'Only you see this book'
        : sure === 'kept'
          ? inWords(book.shared ? 'Shared with everyone here' : 'Only you', sure)
          : 'Who sees this isn’t known until your server answers';
  const SeenBy = book.sharedBy || book.shared || sure === 'unknown' ? Users : Lock;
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
              {mine && (
                <>
                  <button
                    role="menuitem"
                    type="button"
                    disabled={sure !== 'now'}
                    onClick={() => (close(), setDialog('share'))}
                    data-testid="share-book"
                  >
                    <Users size={20} strokeWidth={1.75} />
                    {book.shared ? 'Stop sharing…' : 'Share with everyone here…'}
                  </button>
                  <button
                    role="menuitem"
                    type="button"
                    onClick={() => (close(), setDialog('move'))}
                  >
                    <FolderInput size={20} strokeWidth={1.75} /> Move into another book…
                  </button>
                  <button
                    role="menuitem"
                    type="button"
                    onClick={() => (close(), setDialog('edit'))}
                  >
                    <Pencil size={20} strokeWidth={1.75} /> Edit details
                  </button>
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
            </>
          )}
        </MenuButton>
      </div>

      <div className="grid grid-cols-[112px_minmax(0,1fr)] gap-x-5 gap-y-6 md:grid-cols-[220px_minmax(0,1fr)] md:gap-x-12">
        <Cover book={book} hug className="w-full self-start md:row-span-3" />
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
            {seenBy && (
              <span className="inline-flex items-center gap-1.5" data-testid="book-sharing">
                <SeenBy size={17} strokeWidth={1.75} className="flex-none" aria-hidden /> {seenBy}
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
          <div className="flex flex-col">
            {ebook && <FormatRow book={book} edition={ebook} />}
            {audiobook && <FormatRow book={book} edition={audiobook} />}
          </div>
          {book.jobs.map((j) => (
            <p
              key={j.id}
              className="flex items-center gap-2 text-caption text-text-muted"
              role="status"
              data-testid="book-job"
            >
              <Spinner className="!h-4 !w-4" label="" /> {j.label}
            </p>
          ))}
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
          <StudySection book={book} />
          <FormatsSection book={book} ebook={ebook} audiobook={audiobook} />
          {(book.shelves.length > 0 || !!book.sharedShelves?.length) && (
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
                {book.sharedShelves?.map((s) => (
                  <Link key={s.id} to="/" search={{ shelf: s.id }} className="chip">
                    {s.name} <SharedMark />
                  </Link>
                ))}
              </div>
            </section>
          )}
        </div>
      </div>

      {dialog === 'share' && (
        <SharingDialog books={[book]} share={!book.shared} onClose={() => setDialog(null)} />
      )}
      <EditDetailsDialog book={book} open={dialog === 'edit'} onClose={() => setDialog(null)} />
      <DeleteDialog book={book} open={dialog === 'delete'} onClose={() => setDialog(null)} />
      <ShelfDialog book={book} open={dialog === 'shelf'} onClose={() => setDialog(null)} />
      <MoveIntoDialog book={book} open={dialog === 'move'} onClose={() => setDialog(null)} />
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
  const [starting, setStarting] = useState(false);
  const navigate = useNavigate();
  const say = useSnack();
  /** Listen always plays and opens the player, as Read opens the reader. */
  const listen = async (edition: Edition) => {
    setStarting(true);
    try {
      if (a.editionId === edition.id) audio.play();
      else await audio.load(edition.id, { autoplay: true, book });
      await navigate({ to: '/listen/$editionId', params: { editionId: edition.id } });
    } catch (e) {
      say(errorMessage(e, 'The audiobook couldn’t be loaded.'));
    } finally {
      setStarting(false);
    }
  };
  if (!ebook && !audiobook) {
    return (
      <p className="text-caption text-text-muted">
        There’s nothing Carrel can open in this book yet. See Files below.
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
          disabled={starting}
          onClick={() => void listen(audiobook)}
        >
          {starting ? (
            <Spinner className="!h-5 !w-5" label="" />
          ) : (
            <Headphones size={22} strokeWidth={1.75} />
          )}
          Listen
        </button>
      )}
    </div>
  );
}

/**
 * One way into the book, "Ebook · EPUB" or "Audiobook · AI narration · George", and how far along it is.
 * With more than one of the kind, it is the menu that picks which one Read or Listen uses.
 */
function FormatRow({ book, edition }: { book: BookDetail; edition: Edition }) {
  const a = useAudio();
  const qc = useQueryClient();
  const say = useSnack();
  const { kind } = edition;
  const options = splitEditions(book.editions).book.filter((e) => e.kind === kind && openable(e));
  const choose = useMutation({
    mutationFn: (id: string) => api.updateEdition(id, { preferred: true }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: qk.book(book.id) }),
    onError: (e) => say(errorMessage(e)),
  });
  const what = kind === 'audiobook' ? 'Audiobook' : 'Ebook';
  const name = editionName(edition);
  const isThis = a.editionId === edition.id && a.chapters.length > 0;
  const p = edition.progress;
  let sub = p
    ? `${kind === 'audiobook' ? 'Listened' : 'Read'} ${pct(p.fraction)}%${p.label ? ` · ${p.label}` : ''}`
    : `Not started${edition.durationMs ? ` · ${left(edition.durationMs)}` : ''}`;
  let fraction = p?.fraction;
  if (isThis) {
    const c = chapterInfo(a);
    fraction = a.durationMs ? a.positionMs / a.durationMs : fraction;
    sub = [
      a.playing ? 'Now playing' : 'Paused',
      c.chapter?.title,
      `${left(c.leftInChapterMs)} left in chapter`,
    ]
      .filter(Boolean)
      .join(' · ');
  }
  const Glyph = kind === 'audiobook' ? Headphones : BookOpen;
  const body = (
    <>
      <span className="lead text-primary">
        {isThis && a.playing ? <PlayGlyph size={22} /> : <Glyph size={24} strokeWidth={1.75} />}
      </span>
      <span className="grow gap-1">
        <span className="truncate text-body">{name === what ? what : `${what} · ${name}`}</span>
        {fraction !== undefined && (
          <ProgressBar
            fraction={fraction}
            label={kind === 'audiobook' ? 'Listening progress' : 'Reading progress'}
          />
        )}
        <span
          className="truncate text-caption text-text-muted"
          data-testid={kind === 'ebook' ? 'reading-line' : 'listening-line'}
        >
          {sub}
        </span>
      </span>
    </>
  );
  if (options.length < 2)
    return (
      <div className="row row-tall -mx-4 !w-auto" data-testid={`${kind}-row`}>
        {body}
      </div>
    );
  return (
    <div className="-mx-4" data-testid={`${kind}-row`}>
      <MenuButton
        label={`${what}, ${name}. ${sub}. Choose the ${kind === 'audiobook' ? 'audiobook to play' : 'ebook to read'}`}
        className="row row-tall"
        align="left"
        icon={
          <>
            {body}
            <ChevronDown size={20} className="flex-none text-text-muted" />
          </>
        }
      >
        {(close) =>
          options.map((e) => (
            <button
              key={e.id}
              role="menuitemradio"
              aria-checked={e.id === edition.id}
              type="button"
              className="!min-h-14 !items-start !py-2"
              onClick={() => {
                close();
                if (e.id !== edition.id) choose.mutate(e.id);
              }}
            >
              <Check
                size={18}
                className={`mt-0.5 flex-none ${e.id === edition.id ? 'text-primary' : 'invisible'}`}
              />
              <span className="flex w-[260px] flex-col">
                <span className="truncate">{editionName(e)}</span>
                <span className="truncate text-caption text-text-muted">
                  {[
                    extentLabel(e),
                    editionSharedLine(book, e) ?? editionProvenance(book, e),
                    e.durationMs ? left(e.durationMs) : bytes(e.sizeBytes),
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </span>
              </span>
            </button>
          ))
        }
      </MenuButton>
    </div>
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

function NotesRow({ book }: { book: BookDetail }) {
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
        <span className="grow !flex-row flex-wrap items-center justify-between gap-x-4 gap-y-1">
          <span className="text-body">Notes and highlights</span>
          <WhoSees book={book} seen={ONLY_YOU} always />
        </span>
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

function FormatsSection({
  book,
  ebook,
  audiobook,
}: {
  book: BookDetail;
  ebook?: Edition;
  audiobook?: Edition;
}) {
  const [removing, setRemoving] = useState<Edition | null>(null);
  const [adding, setAdding] = useState(false);
  return (
    <section aria-labelledby="formats-h" className="flex flex-col gap-2">
      <h2 id="formats-h" className="text-heading">
        Files
      </h2>
      <div className="card divide-y divide-border">
        {splitEditions(book.editions).book.map((e) => (
          <EditionFormat
            key={e.id}
            book={book}
            edition={e}
            opens={e.id === ebook?.id || e.id === audiobook?.id}
            onRemove={() => setRemoving(e)}
          />
        ))}
      </div>
      <button
        type="button"
        className="row -mx-4 !w-auto"
        onClick={() => setAdding(true)}
        data-testid="add-file"
      >
        <span className="lead">
          <Plus size={22} strokeWidth={1.75} className="text-primary" />
        </span>
        <span className="grow text-body text-primary">Add a file</span>
      </button>
      {adding && <AddFileDialog book={book} onClose={() => setAdding(false)} />}
      <RemoveBookEdition book={book} edition={removing} onClose={() => setRemoving(null)} />
    </section>
  );
}

/** Asking who would see a file, and changing it. */
const WHO_SEES = ['who-sees'];

function EditionFormat({
  book,
  edition,
  opens,
  onRemove,
}: {
  book: BookDetail;
  edition: Edition;
  opens: boolean;
  onRemove: () => void;
}) {
  const [open, setOpen] = useState(false);
  const qc = useQueryClient();
  const say = useSnack();
  const navigate = useNavigate();
  const multi = edition.files.length > 1;
  const label = FORMAT_LABEL[edition.format] ?? edition.format.toUpperCase();
  const name = editionName(edition);
  const kind =
    edition.kind === 'audiobook'
      ? 'Audiobook'
      : edition.format === 'pdf'
        ? 'PDF document'
        : 'Ebook';
  const own = splitEditions(book.editions).book;
  const choosable =
    openable(edition) &&
    own.includes(edition) &&
    own.filter((e) => e.kind === edition.kind && openable(e)).length > 1;
  const p = edition.progress;
  // Under Study it says what it is and how far along; among the files, where it came from and how big it is.
  const parts = (
    own.includes(edition)
      ? [
          extentLabel(edition),
          editionProvenance(book, edition),
          multi ? plural(edition.files.length, 'file') : edition.files[0]?.name,
          bytes(edition.sizeBytes),
          edition.durationMs ? left(edition.durationMs) : undefined,
          edition.pageCount ? plural(edition.pageCount, 'page') : undefined,
        ]
      : [
          extentLabel(edition),
          edition.kind === 'audiobook' ? 'Audio' : label,
          isAiMade(edition.provenance) ? 'AI-made' : undefined,
          p
            ? `${pct(p.fraction)}%`
            : edition.durationMs
              ? left(edition.durationMs)
              : bytes(edition.sizeBytes),
        ]
  ).filter(Boolean);
  const note =
    choosable && opens
      ? edition.kind === 'audiobook'
        ? 'Listen plays this one.'
        : 'Read opens this one.'
      : undefined;
  const update = useMutation({
    mutationFn: (preferred: boolean) => api.updateEdition(edition.id, { preferred }),
    onSuccess: (_e, preferred) => {
      void qc.invalidateQueries({ queryKey: qk.book(book.id) });
      say(preferred ? `${name} opens from now on.` : 'Carrel chooses again.');
    },
    onError: (e) => say(errorMessage(e)),
  });
  const clearOld = useMutation({
    mutationFn: () => api.removeReplacedAudio(edition.id),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: qk.book(book.id) });
      say('Removed the older audio.');
    },
    onError: (e) => say(errorMessage(e)),
  });
  const companion = !own.includes(edition);
  const can = canChangeEdition(book, edition);
  const sure = useHowSure()(book.id, [book]) === 'now';
  // (That someone hid it is only said when it is sure how it is now.)
  const added = sure
    ? editionAddedLine(book, edition)
    : edition.addedBy
      ? `Added by ${edition.addedBy.name}`
      : edition.yours && 'You added this';
  const sharing = editionSharing(book, edition);
  /** What came with a shared book, or was shared on one */
  const seenByOthers = edition.yours
    ? !!edition.shared
    : !!book.shared && !(edition.hidden && !edition.addedBy);
  /** Why the file can't be taken from the others by itself, when the server says so: stopping is then the offer */
  const [onlyOne, setOnlyOne] = useState<string | null>(null);
  /** Before others get to see the file, they are asked, with what the others will see. */
  const [showing, setShowing] = useState<'share' | 'show' | null>(null);
  const [changed, setChanged] = useState(false);
  /** One change at a time: so nothing about one file comes over the question about another. */
  const busy = useIsMutating({ mutationKey: WHO_SEES }) > 0;
  const changeSharing = useMutation({
    mutationKey: WHO_SEES,
    mutationFn: ({
      what,
      agreed,
    }: {
      what: EditionSharing;
      /** What the server said it would do, when it was looked at first */
      agreed?: PreviewResponse;
    }) =>
      howSure.change([book.id], () =>
        changeWhoSees(api, { type: 'file', id: edition.id }, what, agreed?.mark),
      ),
    onSuccess: (now, { what, agreed }) => {
      setShowing(null);
      const effects = agreed?.effects;
      say(
        editionSharingDone(
          what,
          // (As the file is now: its book's owner may have hidden it since it was looked at.)
          now.hiddenByOwner ? (book.sharedBy?.name ?? 'the book’s owner') : undefined,
          effects?.operation === 'setEditionHidden' ? effects.seenBy : undefined,
        ),
      );
    },
    onError: (e, { what }) => {
      // It's something else by now: it's asked, as things are.
      if (changedSince(e)) {
        setChanged(true);
        if (what === 'share' || what === 'show') setShowing(what);
        return void qc.invalidateQueries({ queryKey: ['preview'] });
      }
      // (Closed first: a snackbar isn't drawn over a dialog.)
      setShowing(null);
      if (isLastShared(e)) setOnlyOne(LAST_SHARED);
      else say(wasRefused(e) ? errorMessage(e) : NOT_KNOWN);
    },
    onSettled: () => void qc.invalidateQueries({ queryKey: ['library'] }),
  });
  // This page may be an old one, so whether anyone else gets to see the file is asked of the server each time.
  const lookFirst = useMutation({
    mutationKey: WHO_SEES,
    mutationFn: (what: 'share' | 'show') =>
      api.previewChange(showingOne({ type: 'file', id: edition.id }, what)),
    onSuccess: (agreed, what) => {
      // (The mark goes along all the same: the book may be shared by the time this arrives.)
      if (nobodyElseSees(agreed)) changeSharing.mutate({ what, agreed });
      else setShowing(what);
    },
    onError: (e) => say(errorMessage(e)),
  });
  const chooseWhoSees = (what: EditionSharing) => {
    setChanged(false);
    if (what === 'share' || what === 'show') lookFirst.mutate(what);
    else changeSharing.mutate({ what });
  };
  const setExtent = useMutation({
    mutationFn: (extent: 'full' | 'companion') =>
      api.updateEdition(edition.id, {
        extent,
        ...(edition.preferred ? { preferred: false } : {}),
      }),
    onSuccess: (_e, extent) => {
      void qc.invalidateQueries({ queryKey: ['library'] });
      say(
        extent === 'full'
          ? `${name} is one of the book’s files now.`
          : `${name} is under Study now.`,
      );
    },
    onError: (e) => say(errorMessage(e)),
  });
  const [asking, setAsking] = useState(false);
  const separate = useMutation({
    mutationFn: () => howSure.change([book.id], () => api.separateEdition(edition.id)),
    onSuccess: (made) => {
      setAsking(false);
      if (audio.getSnapshot().editionId === edition.id) audio.close();
      say(
        `“${made.title}” is a book of its own now.${seenByOthers ? ' Only you see it.' : ''}`,
        'Open',
        () => {
          void navigate({ to: '/books/$bookId', params: { bookId: made.id } });
        },
      );
    },
    onError: (e) => {
      // (Closed first: a snackbar isn't drawn over a dialog.)
      setAsking(false);
      if (isLastShared(e)) setOnlyOne(LAST_SHARED_LEAVES);
      else say(errorMessage(e));
    },
    onSettled: () => void qc.invalidateQueries({ queryKey: ['library'] }),
  });
  const openIt = () => {
    if (edition.kind === 'ebook')
      return void navigate({ to: '/read/$editionId', params: { editionId: edition.id } });
    audio
      .load(edition.id, { autoplay: true, book })
      .then(() => navigate({ to: '/listen/$editionId', params: { editionId: edition.id } }))
      .catch((e) => say(errorMessage(e, 'The audiobook couldn’t be loaded.')));
  };
  const replaced = edition.replacedFiles ?? [];
  const segments = new Map((edition.segments ?? []).map((sg) => [sg.fileId, sg]));
  return (
    <div data-testid="edition-row">
      <div className="flex items-center gap-4 px-4 py-3">
        <span className="flex h-10 w-10 flex-none items-center justify-center rounded-[10px] bg-surface-2 text-text-muted">
          {edition.kind === 'audiobook' ? (
            <Headphones size={20} strokeWidth={1.75} />
          ) : companion ? (
            <BookOpen size={20} strokeWidth={1.75} />
          ) : (
            <FileText size={20} strokeWidth={1.75} />
          )}
        </span>
        {/* Who sees it stands beside the file where there is room, and below it where there isn't. */}
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-4 gap-y-1">
          <div className="min-w-0 flex-[1_1_220px]">
            {companion && openable(edition) ? (
              <button
                type="button"
                className="-mx-1 block w-[calc(100%+8px)] rounded-[8px] px-1 text-left hover:bg-surface-2"
                onClick={openIt}
                data-testid="companion-row"
              >
                <span className="block truncate text-body">{name}</span>
                <span className="block truncate text-caption text-text-muted">
                  {parts.join(' · ')}
                </span>
              </button>
            ) : (
              <>
                <p className="text-body">
                  {name}
                  {!companion && (
                    <span className="text-text-muted">
                      {' '}
                      · {name === label ? kind : `${kind}, ${label}`}
                    </span>
                  )}
                </p>
                <p
                  className="text-caption break-words text-text-muted sm:truncate"
                  title={parts.join(' · ')}
                >
                  {parts.join(' · ')}
                </p>
              </>
            )}
            {added && (
              <p className="text-caption text-text-muted" data-testid="edition-sharing">
                {added}
              </p>
            )}
            {note && <p className="text-caption text-text-muted">{note}</p>}
            {replaced.length > 0 && (
              <p className="text-caption text-text-muted">
                Older audio kept: {plural(replaced.length, 'file')},{' '}
                {bytes(replaced.reduce((n, f) => n + f.sizeBytes, 0))}
              </p>
            )}
          </div>
          <WhoSees book={book} seen={editionSeenBy(book, edition)} />
        </div>
        {multi ? (
          <button
            type="button"
            className="btn btn-sm max-sm:hidden"
            onClick={() => setOpen((o) => !o)}
            aria-expanded={open}
          >
            {open ? 'Hide files' : 'Show files'}
          </button>
        ) : edition.files[0] ? (
          <a
            className="btn btn-sm max-sm:hidden"
            href={edition.files[0].url}
            download={edition.files[0].name}
            aria-label={`Download ${label}, ${bytes(edition.sizeBytes)}`}
          >
            <Download size={18} /> Download
          </a>
        ) : null}
        <MenuButton label={`More for ${name}`} icon={<Ellipsis size={22} />}>
          {(close) => (
            <>
              {openable(edition) && (
                <button role="menuitem" type="button" onClick={() => (close(), openIt())}>
                  {edition.kind === 'ebook' ? (
                    <BookOpen size={20} strokeWidth={1.75} />
                  ) : (
                    <Headphones size={20} strokeWidth={1.75} />
                  )}
                  {edition.kind === 'ebook' ? 'Read this one' : 'Listen to this one'}
                </button>
              )}
              {choosable &&
                (edition.preferred ? (
                  <button
                    role="menuitem"
                    type="button"
                    onClick={() => (close(), update.mutate(false))}
                  >
                    <RefreshCw size={20} strokeWidth={1.75} /> Let Carrel choose
                  </button>
                ) : (
                  <button
                    role="menuitem"
                    type="button"
                    onClick={() => (close(), update.mutate(true))}
                  >
                    <Check size={20} strokeWidth={1.75} /> Open this one by default
                  </button>
                ))}
              {multi && (
                <button role="menuitem" type="button" onClick={() => (close(), setOpen(true))}>
                  <Download size={20} strokeWidth={1.75} /> Show files
                </button>
              )}
              {!multi && edition.files[0] && (
                <a
                  role="menuitem"
                  href={edition.files[0].url}
                  download={edition.files[0].name}
                  onClick={close}
                >
                  <Download size={20} strokeWidth={1.75} /> Download
                </a>
              )}
              {sharing && (
                <button
                  role="menuitem"
                  type="button"
                  disabled={busy || !sure}
                  onClick={() => (close(), chooseWhoSees(sharing))}
                  data-testid="change-who-sees"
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
              {can && replaced.length > 0 && (
                <button role="menuitem" type="button" onClick={() => (close(), clearOld.mutate())}>
                  <Trash2 size={20} strokeWidth={1.75} /> Remove the older audio
                </button>
              )}
              {!can ? null : companion ? (
                <button
                  role="menuitem"
                  type="button"
                  onClick={() => (close(), setExtent.mutate('full'))}
                >
                  <FileText size={20} strokeWidth={1.75} /> Take out of Study
                </button>
              ) : (
                own.length > 1 && (
                  <button
                    role="menuitem"
                    type="button"
                    onClick={() => (close(), setExtent.mutate('companion'))}
                  >
                    <Layers size={20} strokeWidth={1.75} /> Move to Study
                  </button>
                )
              )}
              {can && book.editions.length > 1 && (
                <button role="menuitem" type="button" onClick={() => (close(), setAsking(true))}>
                  <BookOpen size={20} strokeWidth={1.75} /> Make it its own book…
                </button>
              )}
              {can && book.editions.length > 1 && (
                <>
                  <div className="divider !my-1" />
                  <button
                    role="menuitem"
                    type="button"
                    className="danger"
                    onClick={() => (close(), onRemove())}
                  >
                    <Trash2 size={20} strokeWidth={1.75} /> Remove…
                  </button>
                </>
              )}
            </>
          )}
        </MenuButton>
      </div>
      {onlyOne && (
        <SharingDialog
          books={[book]}
          share={false}
          note={onlyOne}
          onClose={() => setOnlyOne(null)}
        />
      )}
      {showing && (
        <ShowFileDialog
          one={{ type: 'file', id: edition.id }}
          what={showing}
          problem={changed ? 'It changed while you were looking. Look again.' : undefined}
          busy={changeSharing.isPending}
          onYes={(agreed) => changeSharing.mutate({ what: showing, agreed })}
          onClose={() => setShowing(null)}
        />
      )}
      {asking && (
        <SeparateDialog
          book={book}
          edition={edition}
          busy={separate.isPending}
          onSeparate={() => separate.mutate()}
          onClose={() => setAsking(false)}
        />
      )}
      {multi && open && (
        <ul className="border-t border-border bg-surface-2/50 py-1">
          {edition.files.map((f) => {
            const sg = segments.get(f.id);
            return (
              <li key={f.id} className="flex items-center gap-3 py-1 pr-2 pl-[72px]">
                <span className="min-w-0 flex-1 truncate text-caption">
                  {sg ? sg.title : f.name}
                  {sg?.provenance?.voiceName && (
                    <span className="text-text-muted"> · {sg.provenance.voiceName}</span>
                  )}
                </span>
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
            );
          })}
        </ul>
      )}
    </div>
  );
}

function SeparateDialog({
  book,
  edition,
  busy,
  onSeparate,
  onClose,
}: {
  book: BookDetail;
  edition: Edition;
  busy: boolean;
  onSeparate: () => void;
  onClose: () => void;
}) {
  const words = separateWords(book, edition);
  return (
    <Dialog
      open
      title={words.title}
      onClose={onClose}
      footer={
        <>
          <span className="flex-1" />
          <button type="button" className="btn" onClick={onClose} data-autofocus>
            Cancel
          </button>
          <button type="button" className="btn btn-primary" onClick={onSeparate} disabled={busy}>
            {words.button}
          </button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        {words.text.map((paragraph) => (
          <p key={paragraph} className="text-body">
            {paragraph}
          </p>
        ))}
      </div>
    </Dialog>
  );
}

function RemoveBookEdition({
  book,
  edition,
  onClose,
}: {
  book: BookDetail;
  edition: Edition | null;
  onClose: () => void;
}) {
  const qc = useQueryClient();
  const say = useSnack();
  const [stopping, setStopping] = useState(false);
  const remove = useMutation({
    mutationFn: ({ e, mark }: { e: Edition; mark: string }) => api.removeEdition(e.id, mark),
    onSuccess: (_r, { e }) => {
      if (audio.getSnapshot().editionId === e.id) audio.close();
      onClose();
      void qc.invalidateQueries({ queryKey: qk.book(book.id) });
      void qc.invalidateQueries({ queryKey: ['library'] });
      say(`Removed ${editionName(e)}.`);
    },
    // It's something else by now: the question is asked again as things are.
    onError: () => void qc.invalidateQueries({ queryKey: ['preview'] }),
  });
  return (
    <>
      {stopping && (
        <SharingDialog
          books={[book]}
          share={false}
          note="This is the only file others can open in this book. Stop sharing the book, and then you can remove it."
          onClose={() => setStopping(false)}
        />
      )}
      <RemoveEditionDialog
        onStopSharing={() => {
          remove.reset();
          onClose();
          setStopping(true);
        }}
        editionId={edition?.id}
        title="Remove this edition?"
        keep="Keep it"
        remove="Remove"
        busy={remove.isPending}
        problem={remove.error ? removalError(remove.error) : undefined}
        onRemove={(mark) => edition && remove.mutate({ e: edition, mark })}
        onClose={() => {
          remove.reset();
          onClose();
        }}
      />
    </>
  );
}

/**
 * Everything made from the book or about it: condensed versions, excerpts, summaries, flashcards, notes.
 * The book itself is in the rows under Read and Listen.
 */
/**
 * What has a row under Study: what is read as text, and a PDF or EPUB to open. What is shared keeps its row whatever
 * its newest version is, for its maker and for the others. (Read-along and transcripts go with their files.)
 */
const underStudy = (d: DerivedItem | SharedDerivedItem) =>
  isReadableDerived(d) ||
  (d.kind !== 'read_along' &&
    d.kind !== 'transcript' &&
    (d.format === 'pdf' || d.format === 'epub' || !!d.shared || 'by' in d));

function StudySection({ book }: { book: BookDetail }) {
  const { companions } = splitEditions(book.editions);
  // One's own, and then what others shared.
  const items = [...(book.derived ?? []), ...(book.sharedDerived ?? [])].filter(underStudy);
  const [adding, setAdding] = useState(false);
  const tick = useShareChoice();
  const closeAdding = () => (setAdding(false), tick.clear());
  const [removing, setRemoving] = useState<Edition | null>(null);
  const qc = useQueryClient();
  const say = useSnack();
  const add = useMutation({
    mutationFn: (picked: BookSummary[]) => {
      const bookIds = picked.map((b) => b.id);
      const share = !!book.shared && tick.isFor(bookIds, book.id);
      return howSure.change([book.id, ...bookIds], () =>
        api.moveIntoBook(book.id, { bookIds, ...(share ? { share } : {}) }),
      );
    },
    onSuccess: (_b, picked) => {
      if (picked.some((b) => b.id === audio.getSnapshot().book?.id)) audio.close();
      closeAdding();
      say(
        picked.length === 1
          ? `“${picked[0].title}” is under Study now.`
          : `${plural(picked.length, 'book')} are under Study now.`,
      );
    },
    onError: (e) => say(errorMessage(e)),
    onSettled: () => void qc.invalidateQueries({ queryKey: ['library'] }),
  });
  return (
    <section aria-labelledby="study-h" className="flex flex-col gap-2">
      <h2 id="study-h" className="text-heading">
        Study
      </h2>
      {companions.length + items.length > 0 && (
        <div className="card divide-y divide-border">
          {companions.map((e) => (
            <EditionFormat
              key={e.id}
              book={book}
              edition={e}
              opens={false}
              onRemove={() => setRemoving(e)}
            />
          ))}
          {items.map((d) => (
            <DerivedRow key={d.id} book={book} item={d} />
          ))}
        </div>
      )}
      <div className="flex flex-col">
        <Link
          to="/study/decks/$deckId"
          params={{ deckId: book.deck.id }}
          className="row -mx-4 !w-auto"
          data-testid="flashcards-row"
        >
          <span className="lead">
            <Layers size={22} strokeWidth={1.75} />
          </span>
          <span className="grow !flex-row flex-wrap items-center justify-between gap-x-4 gap-y-1">
            <span className="text-body">Flashcards</span>
            <WhoSees book={book} seen={ONLY_YOU} always />
          </span>
          <span className="trail">
            {book.deck.total === 0
              ? 'No cards yet'
              : book.deck.due > 0
                ? `${book.deck.due} due`
                : plural(book.deck.total, 'card')}
            <ChevronRight size={20} />
          </span>
        </Link>
        <NotesRow book={book} />
        {canChangeBook(book) && (
          <button
            type="button"
            className="row -mx-4 !w-auto"
            onClick={() => setAdding(true)}
            data-testid="add-to-study"
          >
            <span className="lead">
              <Plus size={22} strokeWidth={1.75} className="text-primary" />
            </span>
            <span className="grow">
              <span className="text-body text-primary">Add from your library</span>
              <span className="text-caption text-text-muted">
                Workbooks and guides that go with this book
              </span>
            </span>
          </button>
        )}
      </div>
      <RemoveBookEdition book={book} edition={removing} onClose={() => setRemoving(null)} />
      <BookPicker
        open={adding}
        onClose={closeAdding}
        title="Add to Study"
        note={(picked) => (
          <>
            Workbooks, guides and other books that go with this one. They move here and leave the
            list of books. You can make each a book of its own again.
            {picked.length > 0 && (
              <MovedSharing
                from={picked}
                into={book}
                share={tick.isFor(
                  picked.map((b) => b.id),
                  book.id,
                )}
                onShare={(on) =>
                  tick.set(
                    on,
                    picked.map((b) => b.id),
                    book.id,
                  )
                }
              />
            )}
          </>
        )}
        own
        without={[book.id]}
        authors={book.authors}
        multiple
        busy={add.isPending}
        onPick={(picked) => add.mutate(picked)}
      />
    </section>
  );
}

/** Move this book into another one: as something that goes with it, or as another copy of the same book. */
function MoveIntoDialog({
  book,
  open,
  onClose,
}: {
  book: BookDetail;
  open: boolean;
  onClose: () => void;
}) {
  const [into, setInto] = useState<BookSummary | null>(null);
  const [as, setAs] = useState<'companion' | 'full'>('companion');
  const tick = useShareChoice();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const say = useSnack();
  const close = () => (setInto(null), tick.clear(), onClose());
  const move = useMutation({
    mutationFn: (target: BookSummary) =>
      howSure.change([target.id, book.id], () =>
        api.moveIntoBook(target.id, {
          bookIds: [book.id],
          as,
          ...(target.shared && tick.isFor([book.id], target.id) ? { share: true } : {}),
        }),
      ),
    onSuccess: async (_b, target) => {
      if (audio.getSnapshot().book?.id === book.id) audio.close();
      close();
      // This page is of a book that isn't one any more.
      await navigate({ to: '/books/$bookId', params: { bookId: target.id }, replace: true });
      qc.removeQueries({ queryKey: qk.book(book.id) });
      say(`Moved into “${target.title}”.`);
    },
    onError: (e) => say(errorMessage(e)),
    onSettled: () => void qc.invalidateQueries({ queryKey: ['library'] }),
  });
  return (
    <>
      <BookPicker
        open={open && !into}
        onClose={close}
        title="Move into another book"
        note={`Choose the book that “${book.title}” belongs in.`}
        own
        without={[book.id]}
        authors={book.authors}
        multiple={false}
        onPick={([b]) => setInto(b)}
      />
      <Dialog
        open={open && !!into}
        onClose={close}
        title={into ? `Move into “${into.title}”?` : ''}
        footer={
          <>
            <button type="button" className="btn btn-text" onClick={() => setInto(null)}>
              Choose another
            </button>
            <span className="flex-1" />
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => into && move.mutate(into)}
              disabled={move.isPending}
            >
              {move.isPending && <Spinner className="!h-4 !w-4" label="" />} Move
            </button>
          </>
        }
      >
        <fieldset className="flex flex-col gap-3">
          <legend className="mb-2 text-body">What is “{book.title}” to it?</legend>
          {(
            [
              [
                'companion',
                'Something that goes with it',
                'A workbook, a guide, a companion. It shows under Study.',
              ],
              [
                'full',
                'The same book',
                'Another format or edition. It becomes one of the book’s files.',
              ],
            ] as const
          ).map(([value, label, hint]) => (
            <label key={value} className="flex cursor-pointer items-start gap-3">
              <input
                type="radio"
                name="move-as"
                className="mt-1.5"
                checked={as === value}
                onChange={() => setAs(value)}
              />
              <span>
                <span className="block text-body">{label}</span>
                <span className="block text-caption text-text-muted">{hint}</span>
              </span>
            </label>
          ))}
        </fieldset>
        {into && (
          <p className="mt-4 text-caption empty:hidden">
            <MovedSharing
              from={[book]}
              into={into}
              share={tick.isFor([book.id], into.id)}
              onShare={(on) => tick.set(on, [book.id], into.id)}
            />
          </p>
        )}
      </Dialog>
    </>
  );
}

function DerivedRow({ book, item }: { book: BookDetail; item: DerivedItem | SharedDerivedItem }) {
  const past = goesPast(item, book.furthest);
  const by = 'by' in item ? `Shared by ${item.by.name}` : undefined;
  const sub = [
    by,
    ...(past
      ? ['Goes past where you are']
      : [
          derivedKindLabel(item.kind),
          isReadableDerived(item) ? undefined : item.format.toUpperCase(),
          item.scope.chapter,
          isAiMade(item.provenance) ? 'AI-made' : undefined,
        ]),
  ]
    .filter(Boolean)
    .join(' · ');
  return (
    <Link
      to="/books/$bookId/notes/$itemId"
      params={{ bookId: book.id, itemId: item.id }}
      className="flex items-center gap-4 px-4 py-3 hover:bg-surface-2"
      data-testid="derived-row"
    >
      <span className="flex h-10 w-10 flex-none items-center justify-center rounded-[10px] bg-surface-2 text-text-muted">
        {past ? <EyeOff size={20} strokeWidth={1.75} /> : <FileText size={20} strokeWidth={1.75} />}
      </span>
      <span className="flex min-w-0 flex-1 flex-wrap items-center justify-between gap-x-4 gap-y-1">
        <span className="min-w-0 flex-[1_1_220px]">
          <span className="block truncate text-body">{item.title}</span>
          <span className="block truncate text-caption text-text-muted">{sub}</span>
        </span>
        <WhoSees book={book} seen={derivedSeenBy(book, item)} />
      </span>
      <ChevronRight size={20} className="text-text-muted" />
    </Link>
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
      {book.shared && (
        <p className="mt-3 text-body">
          Nobody else here sees it while it’s in the trash. Once it’s deleted for good:{' '}
          {othersKeep(1).replace(/^W/, 'w')}
        </p>
      )}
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
  const on = new Set([...book.shelves, ...(book.sharedShelves ?? [])].map((s) => s.id));
  const fitting = shelvesFor(shelves.data, [book]);
  const toggle = useMutation({
    mutationFn: async ({ id, add }: { id: string; add: boolean }) =>
      add ? api.addToShelf(id, book.id) : api.removeFromShelf(id, book.id),
    onSuccess: (_r, v) => {
      void qc.invalidateQueries({ queryKey: ['library'] });
      const name = allShelves(shelves.data).find((s) => s.id === v.id)?.name ?? 'the shelf';
      say(v.add ? `Added to ${name}.` : `Took it off ${name}.`);
    },
    onError: (e) => say(errorMessage(e)),
  });
  return (
    <>
      <Dialog open={open && !creating} onClose={onClose} title="Add to shelf" closeButton>
        <div className="-mx-6 flex flex-col">
          <ShelfChoices shelves={fitting} headingClass="px-6 pb-1 pt-2">
            {(s) => {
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
            }}
          </ShelfChoices>
          {shelves.data && !fitting.length && (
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
      <ShelfNameDialog
        open={open && creating}
        onlyMine={!book.shared}
        onClose={() => setCreating(false)}
        onCreated={(id) => {
          setCreating(false);
          toggle.mutate({ id, add: true });
        }}
      />
    </>
  );
}
