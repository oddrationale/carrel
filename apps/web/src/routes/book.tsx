import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { Link, useNavigate, useParams, useRouter } from '@tanstack/react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  BookOpen,
  Check,
  ChevronLeft,
  ChevronRight,
  Ellipsis,
  EyeOff,
  FileText,
  FolderInput,
  Headphones,
  Layers,
  LibraryBig,
  Lock,
  Pencil,
  Plus,
  RefreshCw,
  Trash2,
  Users,
  X,
  type LucideIcon,
} from 'lucide-react';
import { inWords } from '@carrel/client';
import {
  allShelves,
  canChangeBook,
  derivedKindLabel,
  derivedSeenBy,
  editionSeenBy,
  fileLabel,
  isAiMade,
  isReadableDerived,
  ONLY_YOU,
  openable,
  readEdition,
  SHARED_IN_TRASH,
  sharedLine,
  shelvesFor,
  splitEditions,
  studyLine,
  type BookDetail,
  type BookSummary,
  type DerivedItem,
  type Edition,
  type SharedDerivedItem,
} from '@carrel/shared';
import { ShelfChoices } from '../components/ShelfChoices';
import { api, ApiError, errorMessage, qk } from '../lib/api';
import { howSure, useHowSure } from '../lib/how-sure';
import { Cover } from '../components/Cover';
import { AddFileDialog } from '../components/AddFileDialog';
import { BookFiles, useOpenFile } from '../components/BookFiles';
import { BookPicker } from '../components/BookPicker';
import { SharingDialog } from '../components/SharingDialog';
import { MenuButton } from '../components/Menu';
import { Dialog } from '../components/Dialog';
import { useSnack } from '../components/Snackbar';
import { EmptyState, PageLoading, ProgressBar, Spinner } from '../components/ui';
import { PlayGlyph } from '../components/icons';
import { audio, chapterInfo, useAudio } from '../audio/engine';
import { left, pct, plural } from '../lib/format';
import { readerRoute } from '../router';
import { SharedMark } from '../components/SharedMark';
import { WhoSees } from '../components/WhoSees';
import { useWhoSees } from '../components/WhoSeesDialog';
import { libraryHomeOptions } from '../lib/library-queries';
import { MovedSharing } from '../components/MovedSharing';
import { ShelfNameDialog } from './library';
import { goesPast } from './notes';

function stripHtml(s: string): string {
  const doc = new DOMParser().parseFromString(s, 'text/html');
  return (doc.body.textContent ?? '').replace(/\s+\n/g, '\n').trim();
}

export function BookPage() {
  const { bookId } = useParams({ from: '/authed/shell/books/$bookId' });
  const book = useQuery({ queryKey: qk.book(bookId), queryFn: () => api.book(bookId) });
  const router = useRouter();
  const hasEpub = book.data && !!readEdition(book.data);
  useEffect(() => {
    if (hasEpub) void readerRoute.options.component?.preload?.();
  }, [hasEpub]);

  if (book.isPending) return <PageLoading />;
  if (book.isError) {
    const nf = book.error instanceof ApiError && book.error.status === 404;
    return (
      <EmptyState
        title={nf ? 'Book not found' : 'Can’t load this book'}
        action={
          <Link to="/" search={{}} className="btn btn-primary">
            Go to Library
          </Link>
        }
      >
        {nf
          ? 'It may be deleted or no longer shared. If you added files, notes or cards, they are in your library.'
          : errorMessage(book.error)}
      </EmptyState>
    );
  }
  return (
    <BookView
      // (So nothing that is open or ticked is about the book one came from.)
      key={book.data.id}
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

function BookView({ book, onBack }: { book: BookDetail; onBack: () => void }) {
  const a = useAudio();
  const ebook = readEdition(book);
  const audiobook = pickAudiobook(book, a.editionId);

  const [dialog, setDialog] = useState<
    null | 'edit' | 'delete' | 'shelf' | 'move' | 'share' | 'add'
  >(
    // (From the Android app, which adds files here.)
    location.hash === '#add-file' ? 'add' : null,
  );
  /** Their dialog is open: at all of them, or at one. */
  const [files, setFiles] = useState<{ at?: string } | null>(null);
  const [onlyOne, setOnlyOne] = useState<string | null>(null);
  const whoSees = useWhoSees(book, setOnlyOne);
  const own = splitEditions(book.editions).book;
  /** (Also of what can't be opened here: its files can still be downloaded.) */
  const ways = [
    ebook ?? own.find((e) => e.kind === 'ebook'),
    audiobook ?? own.find((e) => e.kind === 'audiobook'),
  ].filter((e) => !!e);
  const mine = canChangeBook(book);
  const home = useQuery(libraryHomeOptions);
  const sure = useHowSure()(book.id, [book]);
  /** Who sees the book: someone else's is theirs to change, and one's own is as sure as the last answer. */
  const seenBy = book.sharedBy
    ? sharedLine(book)
    : !book.shared && !home.data?.hasOtherPeople
      ? undefined
      : inWords(book.shared ? 'Shared by you' : 'Only you', sure);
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
              <button role="menuitem" type="button" onClick={() => (close(), setDialog('add'))}>
                <Plus size={20} strokeWidth={1.75} /> Add file…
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
                    {book.shared ? 'Stop sharing…' : 'Share with everyone…'}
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
        </div>

        <div className="col-span-2 flex flex-col gap-4 md:col-span-1 md:col-start-2">
          <Actions book={book} ebook={ebook} audiobook={audiobook} />
          {book.jump && <JumpPrompt book={book} ebook={ebook} audiobook={audiobook} />}
          <div className="flex flex-col">
            {ways.map((e) => (
              <FormatRow key={e.kind} book={book} edition={e} onOpen={() => setFiles({})} />
            ))}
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
          <StudySection book={book} onFile={(e) => setFiles({ at: e.id })} />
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
      {dialog === 'move' && <MoveIntoDialog book={book} onClose={() => setDialog(null)} />}
      {dialog === 'add' && <AddFileDialog book={book} onClose={() => setDialog(null)} />}
      {files && (
        <BookFiles
          book={book}
          opens={[ebook?.id, audiobook?.id]}
          file={files.at}
          onSharing={(e, what) => whoSees.change({ type: 'file', id: e.id }, what)}
          onLastShared={setOnlyOne}
          onClose={() => setFiles(null)}
        />
      )}
      {whoSees.dialog}
      {onlyOne && (
        <SharingDialog
          books={[book]}
          share={false}
          note={onlyOne}
          onClose={() => setOnlyOne(null)}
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
  const [starting, setStarting] = useState(false);
  const open = useOpenFile(book);
  /** Listen always plays and opens the player, as Read opens the reader. */
  const listen = async (edition: Edition) => {
    setStarting(true);
    await open(edition);
    setStarting(false);
  };
  if (!ebook && !audiobook) {
    return <p className="text-caption text-text-muted">Carrel can’t open this book’s files.</p>;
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

/** One way into the book, "Ebook · EPUB", and how far along it is. It opens the files, to choose another. */
function FormatRow({
  book,
  edition,
  onOpen,
}: {
  book: BookDetail;
  edition: Edition;
  onOpen: () => void;
}) {
  const a = useAudio();
  const { kind } = edition;
  const what = kind === 'audiobook' ? 'Audiobook' : 'Ebook';
  const name = fileLabel(edition, splitEditions(book.editions).book);
  const isThis = a.editionId === edition.id && a.chapters.length > 0;
  const p = edition.progress;
  let sub = !openable(edition)
    ? 'Can’t be opened in Carrel'
    : p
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
  return (
    <button
      type="button"
      className="row row-tall -mx-4 !w-auto"
      aria-haspopup="dialog"
      onClick={onOpen}
      data-testid="open-files"
    >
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
        <WhoSees book={book} seen={editionSeenBy(book, edition)} />
      </span>
      <ChevronRight size={20} className="flex-none text-text-muted" />
    </button>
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
  const text = `You’re further in the ${jump.from}`;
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

/**
 * What has a row under Study: what is read as text, and a PDF or EPUB to open. What is shared keeps its row whatever
 * its newest version is, for its maker and for the others. (Read-along and transcripts go with their files.)
 */
const underStudy = (d: DerivedItem | SharedDerivedItem) =>
  isReadableDerived(d) ||
  (d.kind !== 'read_along' &&
    d.kind !== 'transcript' &&
    (d.format === 'pdf' || d.format === 'epub' || !!d.shared || 'by' in d));

/** Everything made from the book or about it. The book itself is in the rows under Read and Listen. */
function StudySection({ book, onFile }: { book: BookDetail; onFile: (e: Edition) => void }) {
  const { companions } = splitEditions(book.editions);
  // One's own, and then what others shared.
  const items: (DerivedItem | SharedDerivedItem)[] = [
    ...(book.derived ?? []),
    ...(book.sharedDerived ?? []),
  ].filter(underStudy);
  const open = useOpenFile(book);
  return (
    <section aria-labelledby="study-h" className="flex flex-col gap-2">
      <h2 id="study-h" className="text-heading">
        Study
      </h2>
      <div className="flex flex-col">
        {companions.map((e) => (
          <button
            key={e.id}
            type="button"
            className="row row-tall -mx-4 !w-auto"
            onClick={() => (openable(e) ? void open(e) : onFile(e))}
            data-testid="companion-row"
          >
            <StudyRow
              icon={e.kind === 'audiobook' ? Headphones : BookOpen}
              title={fileLabel(e, book.editions)}
              sub={studyLine(e)}
              who={<WhoSees book={book} seen={editionSeenBy(book, e)} />}
            />
          </button>
        ))}
        {items.map((d) => {
          const past = goesPast(d, book.furthest);
          return (
            <Link
              key={d.id}
              to="/books/$bookId/notes/$itemId"
              params={{ bookId: book.id, itemId: d.id }}
              className="row row-tall -mx-4 !w-auto"
              data-testid="derived-row"
            >
              <StudyRow
                icon={past ? EyeOff : FileText}
                title={d.title}
                sub={[
                  'by' in d && `Shared by ${d.by.name}`,
                  ...(past
                    ? ['Past your place']
                    : [
                        derivedKindLabel(d.kind),
                        !isReadableDerived(d) && d.format.toUpperCase(),
                        d.scope.chapter,
                        isAiMade(d.provenance) && 'AI-made',
                      ]),
                ]
                  .filter(Boolean)
                  .join(' · ')}
                who={<WhoSees book={book} seen={derivedSeenBy(book, d)} />}
              />
            </Link>
          );
        })}
        <Link
          to="/study/decks/$deckId"
          params={{ deckId: book.deck.id }}
          className="row row-tall -mx-4 !w-auto"
          data-testid="flashcards-row"
        >
          <StudyRow
            icon={Layers}
            title="Flashcards"
            sub={
              book.deck.total === 0
                ? 'No cards yet'
                : book.deck.due > 0
                  ? `${book.deck.due} due`
                  : plural(book.deck.total, 'card')
            }
            who={<WhoSees book={book} seen={ONLY_YOU} always />}
          />
        </Link>
      </div>
    </section>
  );
}

function StudyRow({
  icon: Icon,
  title,
  sub,
  who,
}: {
  icon: LucideIcon;
  title: string;
  sub: string;
  who: ReactNode;
}) {
  return (
    <>
      <span className="lead">
        <Icon size={22} strokeWidth={1.75} />
      </span>
      {/* Who sees it stands beside it where there is room, and below it where there isn't. */}
      <span className="flex min-w-0 flex-1 flex-wrap items-center justify-between gap-x-4 gap-y-1">
        <span className="min-w-0 flex-[1_1_220px]">
          <span className="block truncate text-body">{title}</span>
          <span className="block truncate text-caption text-text-muted">{sub}</span>
        </span>
        {who}
      </span>
      <ChevronRight size={20} className="flex-none text-text-muted" />
    </>
  );
}

/** Move this book into another one: as something that goes with it, or as another copy of the same book. */
function MoveIntoDialog({ book, onClose }: { book: BookDetail; onClose: () => void }) {
  const [into, setInto] = useState<BookSummary | null>(null);
  const [as, setAs] = useState<'companion' | 'full'>('companion');
  const [share, setShare] = useState(false);
  const navigate = useNavigate();
  const qc = useQueryClient();
  const say = useSnack();
  const move = useMutation({
    mutationFn: (target: BookSummary) =>
      howSure.change([target.id, book.id], () =>
        api.moveIntoBook(target.id, {
          bookIds: [book.id],
          as,
          ...(target.shared && share ? { share } : {}),
        }),
      ),
    onSuccess: async (_b, target) => {
      if (audio.getSnapshot().book?.id === book.id) audio.close();
      onClose();
      // This page is of a book that isn't one any more.
      await navigate({ to: '/books/$bookId', params: { bookId: target.id }, replace: true });
      qc.removeQueries({ queryKey: qk.book(book.id) });
      say(`Moved into “${target.title}”.`);
    },
    onError: (e) => (onClose(), say(errorMessage(e))),
    onSettled: () => void qc.invalidateQueries({ queryKey: ['library'] }),
  });
  if (!into)
    return (
      <BookPicker
        onClose={onClose}
        title="Move into another book"
        without={book.id}
        authors={book.authors}
        onPick={setInto}
      />
    );
  return (
    <Dialog
      open
      onClose={onClose}
      title={`Move into “${into.title}”?`}
      footer={
        <>
          <button
            type="button"
            className="btn btn-text"
            onClick={() => (setInto(null), setShare(false))}
          >
            Choose another
          </button>
          <span className="flex-1" />
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => move.mutate(into)}
            disabled={move.isPending}
          >
            {move.isPending && <Spinner className="!h-4 !w-4" label="" />} Move
          </button>
        </>
      }
    >
      <fieldset className="flex flex-col gap-3">
        <legend className="mb-2 text-body">Add “{book.title}” as:</legend>
        {(
          [
            ['companion', 'A workbook or guide', 'Shown under Study.'],
            ['full', 'The same book in another format', 'Opens with Read or Listen.'],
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
      <p className="mt-4 text-caption empty:hidden">
        <MovedSharing from={[book]} into={into} share={share} onShare={setShare} />
      </p>
    </Dialog>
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
      say('Saved.');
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
          if (!title.trim()) errs.title = 'Enter a title.';
          if (year.trim() && !/^-?\d{1,4}$/.test(year.trim()))
            errs.year = 'Enter a year, for example 1865.';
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
            Separate authors with commas.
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
      say(`Moved “${book.title}” to trash.`, 'Undo', () => {
        void api
          .restoreBook(book.id)
          .then(() => {
            void qc.invalidateQueries({ queryKey: ['library'] });
            void qc.invalidateQueries({ queryKey: ['study'] });
            say(`Restored “${book.title}”.`);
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
            Cancel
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
        “{book.title}” leaves your library. You can restore it from the trash, with its places,
        cards and shelves.
      </p>
      {book.shared && <p className="mt-3 text-body">{SHARED_IN_TRASH}</p>}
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
      say(v.add ? `Added to ${name}.` : `Removed from ${name}.`);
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
