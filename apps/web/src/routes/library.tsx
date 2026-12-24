import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link, useNavigate } from '@tanstack/react-router';
import {
  keepPreviousData,
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import {
  ChevronDown,
  ChevronRight,
  Ellipsis,
  LayoutGrid,
  ListChecks,
  Lock,
  Pencil,
  Plus,
  Quote,
  Rows3,
  Search,
  Trash2,
  Upload,
  User,
  Users,
  X,
  Library as LibraryIcon,
  ListOrdered,
  Headphones,
} from 'lucide-react';
import type {
  BookSort,
  BooksQuery,
  BookSummary,
  Passage,
  SearchQuery,
  Series,
  Shelf,
} from '@carrel/shared';
import {
  allShelves,
  deleteShelfText,
  PASSAGE_BOOK_PAGE_SIZE,
  searchBooksHeading,
  searchResultIds,
  SEARCH_SELECT_ALL_NOTE,
  SHELF_LIBRARIES,
  shelfGroups,
  shelfSharedLine,
  type ShelfLibrary,
} from '@carrel/shared';
import { ApiError, loadBookPages } from '@carrel/client';
import { api, errorMessage, qk } from '../lib/api';
import { libraryHomeOptions, libraryPagesOptions } from '../lib/library-queries';
import { libraryRoute } from '../router';
import { BookListRow, BookTile } from '../components/BookTile';
import { BookList } from '../components/BookList';
import { FilterButton, FilterChips, useSetSearch } from '../components/Filters';
import { SavedViewBar, SaveViewButton } from '../components/SavedViews';
import { filterQuery, isFiltered, unfiltered } from '../lib/filters';
import { useListSort, viewsOptions } from '../lib/views';
import { Cover } from '../components/Cover';
import { BookControl } from '../components/BookControl';
import { BookSelectionBar } from '../components/BookSelectionBar';
import {
  BookSelectionOrder,
  BookSelectionProvider,
  useBookSelection,
} from '../components/BookSelection';
import { everyBook } from '../lib/every-book';
import { EmptyState, PageLoading, Segmented } from '../components/ui';
import { ContinueLine } from '../components/ContinueLine';
import { Dialog } from '../components/Dialog';
import { InstallHint } from '../components/InstallHint';
import { MenuButton } from '../components/Menu';
import { useSnack } from '../components/Snackbar';
import { isIOS } from '../lib/ios';
import { useRunsServer } from '../lib/me';
import { useOwnPref, type Left } from '../lib/where-left';
import { useKeepPlace } from '../lib/use-where-left';
import { isFrontPage, sameSeries, sameView, type LibrarySearch } from '../lib/library-search';
import { authorLine, clock, plural } from '../lib/format';
import { audio } from '../audio/engine';
import { meQuery } from '../lib/places';
import { LibraryNav } from '../components/LibraryNav';
import { LibraryGlyph } from '../components/icons';
import {
  hasTwoLibraries,
  LIBRARY_NAMES,
  placeName,
  useLibraries,
  usePlace,
} from '../lib/libraries';

/** Server snippets are HTML-escaped text with <mark>; keep only the marks. */
export function safeSnippet(snippet: string): string {
  const esc = snippet
    .replace(/&(?!(amp|lt|gt|quot|#39|#x27);)/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
  return esc.replace(/&lt;mark&gt;/g, '<mark>').replace(/&lt;\/mark&gt;/g, '</mark>');
}

function useDebounced<T>(value: T, ms: number): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = window.setTimeout(() => setV(value), ms);
    return () => window.clearTimeout(t);
  }, [value, ms]);
  return v;
}

// ---------------------------------------------------------------------------------------------
export function LibraryPage() {
  return (
    <BookSelectionProvider>
      <LibraryContent />
    </BookSelectionProvider>
  );
}

function LibraryContent() {
  const active = useBookSelection()?.state.active;
  const search = libraryRoute.useSearch();
  const person = useQuery(meQuery).data?.user.id;
  const opened = useKeepPlace(person, search);
  const offer = useContinueOffer(opened, search);
  useShelfGone(opened, search);
  const target = useChoosing(search.add);
  const navigate = useNavigate({ from: '/' });
  const [text, setText] = useState(search.q ?? '');
  const debounced = useDebounced(text.trim(), 250);
  const inputRef = useRef<HTMLInputElement>(null);

  // URL → field (back/forward)
  useEffect(() => {
    setText((t) => (t.trim() === (search.q ?? '') ? t : (search.q ?? '')));
  }, [search.q]);

  // field → URL
  useEffect(() => {
    if ((search.q ?? '') === debounced) return;
    void navigate({
      search: (s: LibrarySearch) => ({
        ...s,
        q: debounced || undefined,
        in: debounced ? s.in : undefined,
      }),
      replace: true,
    });
  }, [debounced]); // eslint-disable-line react-hooks/exhaustive-deps

  // "/" focuses search
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (
        e.key === '/' &&
        !(e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement)
      ) {
        e.preventDefault();
        inputRef.current?.focus();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const q = search.q ?? '';
  const view = search.view;
  const home = useQuery(libraryHomeOptions);
  // (An empty library has a button of its own, and a shelf is filled with books already here.)
  const canUpload = !!home.data?.total && !q && !search.shelf && !search.add;
  const upload = canUpload && (
    <Link to="/settings/sources" className="btn btn-sm btn-tonal">
      <Upload size={18} className="max-[389px]:hidden" /> Upload books
    </Link>
  );

  return (
    <div className={`flex flex-col gap-6 ${active ? 'pb-36' : offer ? 'pb-24' : ''}`}>
      <header className="flex flex-col gap-5">
        <PlaceHeading />
        <div className="flex flex-wrap items-center gap-3">
          <form
            role="search"
            className="searchfield w-full max-w-[640px] flex-1 basis-[320px]"
            onSubmit={(e) => {
              e.preventDefault();
              // Put the phone's keyboard away: it covers the results.
              if (isIOS) inputRef.current?.blur();
              void navigate({
                search: (s) => ({ ...s, q: text.trim() || undefined }),
                replace: true,
              });
            }}
          >
            <Search size={20} aria-hidden />
            <input
              ref={inputRef}
              type="search"
              aria-label="Search books, authors and text"
              placeholder="Search books, authors and text"
              value={text}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                // (While choosing for a shelf it only clears the box: a second one gives up.)
                if (e.key === 'Escape' && text && (!active || search.add)) {
                  e.preventDefault();
                  setText('');
                }
              }}
              data-testid="library-search"
            />
            {text && (
              <button
                type="button"
                className="iconbtn"
                aria-label="Clear search"
                onClick={() => (setText(''), inputRef.current?.focus())}
              >
                <X size={20} />
              </button>
            )}
          </form>
          {!q && (
            <div className="flex flex-wrap gap-2">
              <Link
                to="/"
                search={{
                  ...(view === 'shelves' ? {} : { view: 'shelves' }),
                  ...(search.whose ? { whose: search.whose } : {}),
                }}
                className="chip"
                aria-pressed={view === 'shelves' || !!search.shelf}
              >
                Shelves
              </Link>
              {(home.data?.hasSeries || view === 'series' || search.series) && (
                <Link
                  to="/"
                  search={view === 'series' ? {} : { view: 'series' }}
                  className="chip"
                  aria-pressed={view === 'series' || !!search.series}
                >
                  Series
                </Link>
              )}
              <Link
                to="/"
                search={view === 'authors' ? {} : { view: 'authors' }}
                className="chip"
                aria-pressed={view === 'authors' || !!search.author}
              >
                Authors
              </Link>
            </div>
          )}
          {upload && <span className="ml-auto">{upload}</span>}
          {q && <SearchReach />}
        </div>
        {target && <ChoosingFor shelf={target} />}
        {(q || !view) && (
          <>
            <SavedViewBar />
            {(isFiltered(search) || search.saved) && (
              <FilterChips>
                <SaveViewButton />
              </FilterChips>
            )}
          </>
        )}
      </header>

      {q ? (
        <SearchResults q={q} />
      ) : view === 'series' ? (
        <>
          <SeriesView />
          <BookSelectionBar />
        </>
      ) : view === 'authors' ? (
        <>
          <AuthorsView />
          <BookSelectionBar />
        </>
      ) : view === 'shelves' ? (
        <>
          <ShelvesView whose={search.whose} />
          <BookSelectionBar />
        </>
      ) : search.series !== undefined ? (
        <FilteredBooks kind="series" id={search.series} />
      ) : search.author ? (
        <FilteredBooks kind="author" id={search.author} />
      ) : search.shelf ? (
        <FilteredBooks kind="shelf" id={search.shelf} />
      ) : search.whose ? (
        <WhoseBooks whose={search.whose} by={search.by} />
      ) : (
        <Home />
      )}
      {offer && !active && <ContinueLine book={offer.book} onDismiss={offer.dismiss} />}
    </div>
  );
}

/** One line to go on reading, when Carrel opened where the front page's Continue isn't in sight. */
function useContinueOffer(opened: Left | undefined, search: LibrarySearch) {
  const [view, setView] = useState(() =>
    opened && (!isFrontPage(opened.search) || opened.y > 200) ? opened.search : undefined,
  );
  const gone = view && !sameView(view, search);
  useEffect(() => {
    if (gone) setView(undefined);
  }, [gone]);
  const book = useQuery(libraryHomeOptions).data?.continue[0];
  return view && !gone && book ? { book, dismiss: () => setView(undefined) } : undefined;
}

/** Carrel doesn't open on a shelf that has been deleted since: it opens on all books. */
function useShelfGone(opened: Left | undefined, search: LibrarySearch) {
  const navigate = useNavigate();
  const shelves = useQuery({ queryKey: qk.shelves, queryFn: api.shelves });
  const [left, setLeft] = useState(opened?.search.shelf);
  const there = allShelves(shelves.data).some((s) => s.id === left?.toLowerCase());
  const known = !!shelves.data && !shelves.isFetching;
  useEffect(() => {
    if (!left || !known) return;
    // (Once: a shelf that is deleted while one looks at it says so.)
    setLeft(undefined);
    // (A saved view of it stays, and says that the shelf has gone.)
    if (!there && search.shelf === left && !search.saved)
      void navigate({ to: '/', search: { add: undefined }, replace: true });
  }, [left, known, there, search.shelf, search.saved, navigate]);
}

/**
 * While books are being chosen for a shelf: tells the selection which shelf and what is on it already, starts it,
 * and goes back to the shelf when it ends.
 */
function useChoosing(add: string | undefined): Shelf | undefined {
  const selection = useBookSelection()!;
  const { dispatch, end, setDestination } = selection;
  const active = selection.state.active;
  const navigate = useNavigate();
  const shelves = useQuery({ queryKey: qk.shelves, queryFn: api.shelves });
  const shelf = add ? allShelves(shelves.data).find((s) => s.id === add) : undefined;
  const members = useQuery({
    queryKey: qk.books({ shelf: add, every: true }),
    queryFn: () => everyBook({ shelf: add! }),
    enabled: !!add,
  }).data;
  const taken = useMemo(() => new Set(members?.map((b) => b.id)), [members]);
  useEffect(() => {
    setDestination(shelf ? { shelf, taken } : undefined);
  }, [shelf, taken, setDestination]);

  const [choosing, setChoosing] = useState<string>();
  useEffect(() => {
    if (add !== choosing) {
      // (A selection from before isn't what is being added.)
      end();
      if (add) dispatch({ type: 'start' });
      setChoosing(add);
    } else if (add && !active) {
      // Back to the shelf, and to the button that this began with.
      void navigate({ to: '/', search: { shelf: add, add: undefined }, replace: true }).then(() =>
        requestAnimationFrame(() =>
          document.querySelector<HTMLElement>('[data-choose]')?.focus({ preventScroll: true }),
        ),
      );
    }
  }, [add, choosing, active, dispatch, end, navigate]);
  // Ticked before it was known what is on the shelf.
  useEffect(() => {
    if (add && active && members) dispatch({ type: 'remove', ids: members.map((b) => b.id) });
  }, [members]); // eslint-disable-line react-hooks/exhaustive-deps
  // An old address: the shelf has been deleted meanwhile.
  const missing = !!add && !!shelves.data && !shelves.isFetching && !shelf;
  useEffect(() => {
    if (missing) void navigate({ to: '/', search: { add: undefined }, replace: true });
  }, [missing, navigate]);
  return shelf;
}

/** What is being done, and how. */
function ChoosingFor({ shelf }: { shelf: Shelf }) {
  const selection = useBookSelection();
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => heading.current?.focus({ preventScroll: true }), []);
  return (
    <section className="card flex items-start gap-3 p-4" aria-labelledby="choosing-h">
      <div className="min-w-0 flex-1">
        <h2
          id="choosing-h"
          ref={heading}
          tabIndex={-1}
          className="text-body-strong outline-none [overflow-wrap:anywhere]"
        >
          Choose books for {shelf.name}
        </h2>
        <p className="text-caption text-text-muted">
          For a run of books, tick the first, then Shift-click or touch and hold the last.
          {shelf.shared &&
            ' Everyone here sees this shelf. You’ll be asked before anything of yours is shared.'}
        </p>
      </div>
      <button type="button" className="btn btn-sm flex-none" onClick={() => selection?.end()}>
        Cancel
      </button>
    </section>
  );
}

/**
 * How far a search reaches from where one is: the shelf, its library, or everywhere. It starts with the place one
 * is in, so that nothing from elsewhere turns up unasked.
 */
function useSearchReach() {
  const search = libraryRoute.useSearch();
  const home = useQuery(libraryHomeOptions);
  const shelves = useQuery({ queryKey: qk.shelves, queryFn: api.shelves });
  const two = hasTwoLibraries(home.data, shelves.data);
  const shelfId = search.shelf?.toLowerCase();
  const shelf = shelfId ? allShelves(shelves.data).find((s) => s.id === shelfId) : undefined;
  const library = shelfId ? shelf && (shelf.shared ? 'shared' : 'mine') : search.whose;
  const here = shelfId ? 'shelf' : search.whose ? 'library' : 'all';
  const reach = search.in === 'all' ? 'all' : search.in === 'library' && two ? 'library' : here;
  const options = [
    ...(shelfId ? [{ value: 'shelf' as const, label: 'This shelf' }] : []),
    ...(library && two ? [{ value: 'library' as const, label: LIBRARY_NAMES[library] }] : []),
    { value: 'all' as const, label: 'Everywhere' },
  ];
  // (A shelf that isn't there any more has no library: then it stays the shelf, with nothing on it.)
  const me = useQuery(meQuery).data?.user.id;
  const place: Pick<SearchQuery, 'shelf' | 'whose'> =
    reach === 'library' && library
      ? { whose: library }
      : reach !== 'all' && shelfId
        ? { shelf: shelfId }
        : {};
  // The filters hold wherever one searches.
  const narrow: Pick<SearchQuery, 'shelf' | 'whose' | 'sharedBy' | 'has' | 'lacks' | 'audience'> = {
    ...place,
    ...filterQuery(search, me, place.whose),
  };
  // (Which library a shelf is in comes with the shelves.)
  const ready = reach !== 'library' || !!library || !!shelves.data;
  return { reach, here, options, narrow, ready, library };
}

function SearchReach() {
  const { reach, here, options } = useSearchReach();
  const navigate = useNavigate({ from: '/' });
  if (options.length < 2) return null;
  return (
    <div className="flex w-full flex-wrap items-center gap-2">
      {/* (On a phone the three choices fill the line, and say what they are.) */}
      <span className="text-caption text-text-muted max-sm:hidden" aria-hidden>
        Search in
      </span>
      <Segmented
        label="Search in"
        value={reach}
        onChange={(v) =>
          void navigate({
            search: (s) => ({ ...s, in: v === here || v === 'shelf' ? undefined : v }),
            replace: true,
          })
        }
        options={options}
      />
    </div>
  );
}

/**
 * The page's heading. On a phone, where there is no sidebar, it names the library one is in and opens the
 * libraries and their shelves.
 */
function PlaceHeading() {
  const libraries = useLibraries();
  const place = usePlace(libraries);
  const [open, setOpen] = useState(false);
  const name = placeName(place, libraries.two);
  const hasViews = !!useQuery(viewsOptions).data?.items.length;
  const close = () => setOpen(false);
  return (
    <>
      <h1 className="sr-only max-lg:hidden">{name}</h1>
      <h1 className="text-display lg:hidden">
        {libraries.two || libraries.own.length > 0 || hasViews ? (
          <button
            type="button"
            className="-mx-2 flex min-h-12 max-w-full items-center gap-2 rounded-[12px] px-2 text-left"
            aria-haspopup="dialog"
            onClick={() => setOpen(true)}
          >
            <span className={libraries.two ? 'text-title !text-[26px] !leading-8' : ''}>
              {name}
            </span>
            <ChevronDown size={24} className="flex-none text-text-muted" aria-hidden />
          </button>
        ) : (
          name
        )}
      </h1>
      <Dialog
        open={open}
        onClose={close}
        title={libraries.two ? 'Libraries' : 'Library'}
        closeButton
      >
        <nav className="-mx-3 flex flex-col gap-4" aria-label="Libraries and shelves">
          <Link
            to="/"
            search={{}}
            className="navlink !min-h-12"
            activeOptions={{ exact: true, includeSearch: true }}
            {...(place?.kind === 'all'
              ? { 'data-status': 'active', 'aria-current': 'page' as const }
              : {})}
            onClick={close}
          >
            <LibraryGlyph size={20} />
            {libraries.two ? LIBRARY_NAMES.all : 'All books'}
          </Link>
          <LibraryNav onNavigate={close} />
        </nav>
      </Dialog>
    </>
  );
}

// ---------------------------------------------------------------------------------------------
function WithSelectionBar({ children }: { children: ReactNode }) {
  return (
    <>
      {children}
      <BookSelectionBar />
    </>
  );
}

function Home() {
  const runs = useRunsServer();
  const search = libraryRoute.useSearch();
  const choosing = !!search.add;
  const home = useQuery(libraryHomeOptions);
  if (home.isPending)
    return (
      <WithSelectionBar>
        <PageLoading />
      </WithSelectionBar>
    );
  if (home.isError)
    return (
      <WithSelectionBar>
        <EmptyState title="Your library couldn’t be loaded">{errorMessage(home.error)}</EmptyState>
      </WithSelectionBar>
    );
  const h = home.data;
  if (h.total === 0 && (h.trashCount ?? 0) > 0) {
    return (
      <WithSelectionBar>
        <EmptyState
          icon={<LibraryIcon size={28} />}
          title="Your library is empty"
          action={
            <div className="flex flex-wrap justify-center gap-2">
              <Link to="/settings/sources" className="btn btn-primary">
                Upload books
              </Link>
              <Link to="/settings/trash" className="btn">
                Open the trash
              </Link>
            </div>
          }
        >
          {plural(h.trashCount ?? 0, 'book is', 'books are')} in the trash.
        </EmptyState>
      </WithSelectionBar>
    );
  }
  if (h.total === 0) {
    return (
      <WithSelectionBar>
        <EmptyState
          icon={<LibraryIcon size={28} />}
          title="No books yet"
          action={
            <Link to="/settings/sources" className="btn btn-primary">
              Upload books
            </Link>
          }
        >
          {runs === false
            ? 'Upload EPUBs, PDFs or audiobooks that you have on this device.'
            : 'Upload EPUBs, PDFs or audiobooks from this device, or put them in a watched folder on your server.'}
        </EmptyState>
      </WithSelectionBar>
    );
  }
  // Only the list, to choose from or to see what the filters leave.
  const listOnly = choosing || isFiltered(search) || !!search.saved;
  return (
    <>
      {!listOnly && (
        <>
          <InstallHint />
          {h.continue.length > 0 && (
            <section aria-labelledby="continue-h" className="flex flex-col gap-4">
              <h2 id="continue-h" className="text-title">
                Continue
              </h2>
              <BookSelectionOrder items={h.continue}>
                <div className="scroller -mx-1 px-1">
                  {h.continue.map((b) => (
                    <div key={b.id} className="w-[148px] flex-none sm:w-[168px]">
                      <BookTile book={b} showProgress coverVariant="full" />
                    </div>
                  ))}
                </div>
              </BookSelectionOrder>
            </section>
          )}
          {h.recentlyAdded.length > 0 && (
            <section aria-labelledby="recent-h" className="flex flex-col gap-4">
              <div className="flex items-center justify-between">
                <h2 id="recent-h" className="text-title">
                  Recently added
                </h2>
              </div>
              <BookSelectionOrder items={h.recentlyAdded}>
                <div className="scroller -mx-1 px-1">
                  {h.recentlyAdded.map((b) => (
                    <div key={b.id} className="w-[112px] flex-none sm:w-[132px]">
                      <BookTile book={b} />
                    </div>
                  ))}
                </div>
              </BookSelectionOrder>
            </section>
          )}
          {h.ownCount === 0 && (
            <p className="max-w-[65ch] text-caption text-text-muted" data-testid="none-of-ones-own">
              Books that people here share show up here. You can upload your own too. Only you see
              those, until you share them.
            </p>
          )}
        </>
      )}
      {/* (Always in the same place: the filter dialog is its, and stays open while filters come and go.) */}
      <AllBooks two={hasTwoLibraries(h, undefined)} total={h.total} />
    </>
  );
}

const SORTS: { value: BookSort; label: string }[] = [
  { value: 'title', label: 'Title' },
  { value: 'author', label: 'Author' },
  { value: 'added', label: 'Recently added' },
  { value: 'opened', label: 'Recently opened' },
];

/** Starts choosing several books among those one is looking at, and ends it. */
function SelectButton() {
  const selection = useBookSelection();
  const active = !!selection?.state.active;
  // (While choosing for a shelf, selecting is what is being done: it ends with Cancel or Add.)
  if (libraryRoute.useSearch().add) return null;
  return (
    <button
      type="button"
      className="btn btn-sm"
      onClick={() => (active ? selection?.end() : selection?.dispatch({ type: 'start' }))}
    >
      <ListChecks size={18} strokeWidth={1.75} aria-hidden /> {active ? 'Done' : 'Select'}
    </button>
  );
}

function SortSelect() {
  const { sort, setSort } = useListSort();
  return (
    <>
      <label className="sr-only" htmlFor="sort">
        Sort by
      </label>
      <span className="relative">
        <select
          id="sort"
          className="h-10 appearance-none rounded-full border border-outline bg-transparent pr-10 pl-4 text-[14px] hover:bg-surface-2 dark:bg-surface"
          value={sort}
          onChange={(e) => setSort(e.target.value as BookSort)}
        >
          {SORTS.map((s) => (
            <option key={s.value} value={s.value}>
              {s.value === 'title'
                ? 'Sorted by title'
                : s.value === 'author'
                  ? 'Sorted by author'
                  : s.value === 'opened'
                    ? 'Recently opened first'
                    : 'Recently added first'}
            </option>
          ))}
        </select>
        <ChevronDown
          size={18}
          className="pointer-events-none absolute top-1/2 right-3.5 -translate-y-1/2 text-text-muted"
        />
      </span>
    </>
  );
}

/** When the filters leave nothing: what happened, and the way back. */
function NothingMatches() {
  const set = useSetSearch();
  return (
    <EmptyState
      title="No books match these filters"
      action={
        <button type="button" className="btn btn-primary" onClick={() => set(unfiltered)}>
          Clear filters
        </button>
      }
    />
  );
}

function LayoutToggle() {
  const [layout, setLayout] = useOwnPref<'grid' | 'list'>('library.layout', 'grid');
  return (
    <div className="seg !p-1" role="radiogroup" aria-label="Layout">
      <button
        type="button"
        role="radio"
        aria-checked={layout === 'grid'}
        className="!h-9 !px-3"
        onClick={() => setLayout('grid')}
        aria-label="Grid"
      >
        <LayoutGrid size={18} />
      </button>
      <button
        type="button"
        role="radio"
        aria-checked={layout === 'list'}
        className="!h-9 !px-3"
        onClick={() => setLayout('list')}
        aria-label="List"
      >
        <Rows3 size={18} />
      </button>
    </div>
  );
}

function BooksView({
  items,
  scope,
  series,
}: {
  items: BookSummary[];
  scope: string;
  /** They are one series, in its order */
  series?: boolean;
}) {
  const [layout] = useOwnPref<'grid' | 'list'>('library.layout', 'grid');
  return (
    <BookSelectionOrder items={items} scope={scope}>
      {layout === 'list' ? (
        <BookList items={items} series={series} />
      ) : (
        <div className="book-grid">
          {items.map((book) => (
            <BookTile key={book.id} book={book} showProgress series={series} />
          ))}
        </div>
      )}
    </BookSelectionOrder>
  );
}

function ShowMoreBooks({ loading, onClick }: { loading: boolean; onClick: () => void }) {
  return (
    <div className="flex justify-center pt-2">
      <button type="button" className="btn" disabled={loading} onClick={onClick} data-more-books>
        Show more
      </button>
    </div>
  );
}

/** One's own library, or the shared one, and whose those books are when several people share. */
function WhoseBooks({ whose, by }: { whose: 'mine' | 'shared'; by?: string }) {
  const home = useQuery(libraryHomeOptions);
  const me = useQuery(meQuery);
  if (home.isPending)
    return (
      <WithSelectionBar>
        <PageLoading />
      </WithSelectionBar>
    );
  if (home.isError)
    return (
      <WithSelectionBar>
        <EmptyState title="Your library couldn’t be loaded">{errorMessage(home.error)}</EmptyState>
      </WithSelectionBar>
    );
  const { ownCount = 0, sharing = [] } = home.data;
  if (whose === 'mine')
    return ownCount ? (
      <AllBooks
        title={LIBRARY_NAMES.mine}
        about="Books you added. Others see one only if you share it."
        total={ownCount}
        query={{ whose }}
      />
    ) : (
      <WithSelectionBar>
        <EmptyState
          icon={<LibraryIcon size={28} />}
          title="No books of your own yet"
          action={
            <Link to="/settings/sources" className="btn btn-primary">
              Upload books
            </Link>
          }
        >
          Only you see the books that you add, until you share them.
        </EmptyState>
      </WithSelectionBar>
    );
  if (!sharing.length)
    return (
      <WithSelectionBar>
        <EmptyState icon={<Users size={28} />} title="Nothing is shared yet">
          Share a book from its ⋯ menu, and everyone here sees it.
        </EmptyState>
      </WithSelectionBar>
    );
  const mine = me.data?.user?.id;
  const people = [
    ...sharing.filter((p) => p.id !== mine),
    ...sharing.filter((p) => p.id === mine).map((p) => ({ ...p, name: 'You' })),
  ];
  // (Someone else may have been chosen among the filters elsewhere, or have stopped sharing.)
  const one = people.find((p) => p.id === by);
  return (
    <>
      {people.length > 1 && (
        <nav aria-label="Shared by" className="-mt-2 flex flex-wrap items-center gap-2">
          <span className="text-caption text-text-muted" aria-hidden>
            Shared by
          </span>
          {[{ id: undefined, name: 'Anyone' }, ...people].map((p) => (
            <Link
              key={p.id ?? ''}
              to="/"
              search={(s) => ({ ...s, whose, by: p.id, saved: undefined })}
              className="chip"
              // (Otherwise everyone's link counts as the current page for each person's too.)
              activeOptions={{ exact: true, includeSearch: true }}
              aria-pressed={one?.id === p.id}
            >
              <span className="max-w-[180px] truncate">{p.name}</span>
            </Link>
          ))}
        </nav>
      )}
      <AllBooks
        title={LIBRARY_NAMES.shared}
        about="Everyone here sees these books."
        total={(one ? [one] : people).reduce((n, p) => n + p.bookCount, 0)}
        query={{ whose }}
      />
    </>
  );
}

function AllBooks({
  two,
  title = two ? LIBRARY_NAMES.all : 'All books',
  about,
  total,
  query = {},
}: {
  /** Whether there are two libraries, so "all" says of what */
  two?: boolean;
  title?: string;
  about?: string;
  total: number;
  query?: Pick<BooksQuery, 'whose' | 'sharedBy'>;
}) {
  const { sort, ready } = useListSort();
  const search = libraryRoute.useSearch();
  const me = useQuery(meQuery).data?.user.id;
  const narrowed = { ...query, ...filterQuery(search, me, query.whose) };
  const books = useInfiniteQuery({
    ...libraryPagesOptions(sort, narrowed),
    enabled: ready,
    placeholderData: keepPreviousData,
  });
  const items = books.data?.pages.flatMap((p) => p.items) ?? [];
  // (The place's total says nothing about what the filters leave of it.)
  const count = books.data?.pages[0].total ?? (isFiltered(search) ? undefined : total);
  return (
    <section aria-labelledby="all-h" className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <h2 id="all-h" className="text-title">
            {/* A phone has the library's name at the top of the page already. */}
            {about ? (
              <>
                <span className="max-md:sr-only">{title} · </span>
                <span className="font-normal text-text-muted max-md:text-text">{count}</span>
                {count !== undefined && (
                  <span className="md:hidden"> {count === 1 ? 'book' : 'books'}</span>
                )}
              </>
            ) : (
              <>
                {title}{' '}
                {count !== undefined && (
                  <span className="font-normal text-text-muted">· {count}</span>
                )}
              </>
            )}
          </h2>
          {about && <p className="text-caption text-text-muted">{about}</p>}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <SortSelect />
          <FilterButton />
          <span className="flex items-center gap-2">
            <LayoutToggle />
            <SelectButton />
          </span>
        </div>
      </div>
      {books.isPending ? (
        <PageLoading />
      ) : books.data ? (
        items.length || !isFiltered(search) ? (
          <BooksView items={items} scope={JSON.stringify({ ...narrowed, sort })} />
        ) : (
          <NothingMatches />
        )
      ) : (
        <EmptyState title="These books couldn’t be loaded">{errorMessage(books.error)}</EmptyState>
      )}
      {books.hasNextPage && (
        <ShowMoreBooks
          loading={books.isFetchingNextPage}
          onClick={() => void books.fetchNextPage()}
        />
      )}
      <BookSelectionBar
        total={books.isPlaceholderData ? 0 : (count ?? 0)}
        all={(current) =>
          items.length === count && !books.isPlaceholderData
            ? Promise.resolve(items)
            : everyBook({ ...narrowed, sort }, current)
        }
      />
    </section>
  );
}

// ---------------------------------------------------------------------------------------------
function FilteredBooks({ kind, id: given }: { kind: 'author' | 'shelf' | 'series'; id: string }) {
  // (An address may have it in capitals. The server's ids have none, and they are compared. A series goes by name.)
  const id = kind === 'series' ? given : given.toLowerCase();
  const navigate = useNavigate();
  const say = useSnack();
  const qc = useQueryClient();
  const authors = useQuery({
    queryKey: qk.authors,
    queryFn: api.authors,
    enabled: kind === 'author',
  });
  const series = useQuery({
    queryKey: qk.series,
    queryFn: api.series,
    enabled: kind === 'series',
  });
  const shelves = useQuery({
    queryKey: qk.shelves,
    queryFn: api.shelves,
    enabled: kind === 'shelf',
  });
  const search = libraryRoute.useSearch();
  const me = useQuery(meQuery).data?.user.id;
  const list = useListSort();
  // A series has an order of its own.
  const sort = kind === 'series' ? undefined : list.sort;
  // All that the address narrows to, not only what the page is named after: a saved view may have several at once,
  // and what is shown, counted and selected has to be the same books.
  const query: BooksQuery = {
    ...(search.series !== undefined ? { series: search.series } : {}),
    ...(search.author ? { author: search.author.toLowerCase() } : {}),
    ...(search.shelf ? { shelf: search.shelf.toLowerCase() } : {}),
    ...(search.whose ? { whose: search.whose } : {}),
    ...filterQuery(search, me, search.whose),
  };
  const books = useInfiniteQuery({
    ...libraryPagesOptions(sort, query),
    enabled: kind === 'series' || list.ready,
    // While filters or sorting change, the books stay in sight. Never those of another shelf, author or series.
    placeholderData: (previous, last) => {
      const before = last?.queryKey[2] as BooksQuery | undefined;
      return before &&
        before.shelf === query.shelf &&
        before.author === query.author &&
        before.series === query.series
        ? previous
        : undefined;
    },
  });
  const items = books.data?.pages.flatMap((p) => p.items) ?? [];
  const count = books.data?.pages[0].total ?? 0;
  const shelf = kind === 'shelf' ? allShelves(shelves.data).find((s) => s.id === id) : undefined;
  const name =
    kind === 'author'
      ? authors.data?.items.find((a) => a.id === id)?.name
      : kind === 'series'
        ? (series.data?.items.find((s) => sameSeries(s.name, id))?.name ?? id)
        : shelf?.name;
  const home = useQuery(libraryHomeOptions);
  const two = hasTwoLibraries(home.data, shelves.data);
  const library = shelf?.shared ? 'shared' : 'mine';
  const [confirm, setConfirm] = useState(false);
  const [renaming, setRenaming] = useState(false);
  // While choosing for a shelf, one only takes books from here.
  const choosing = !!libraryRoute.useSearch().add;
  const del = useMutation({
    mutationFn: () => api.deleteShelf(id),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['library'] });
      say(
        `Deleted the shelf “${name}”. The books stay in ${shelf?.shared ? 'the' : 'your'} library.`,
      );
      void navigate({ to: '/', search: { view: 'shelves' } });
    },
    onError: (e) => say(errorMessage(e)),
  });
  // (Deleted meanwhile, or someone else's: an old address or bookmark.)
  if (kind === 'shelf' && shelves.data && !shelves.isFetching && !shelf)
    // A saved view of it has said so above already.
    return search.saved ? null : (
      <WithSelectionBar>
        <EmptyState
          title="This shelf isn’t here"
          action={
            <Link to="/" search={{ view: 'shelves' }} className="btn btn-primary">
              See your shelves
            </Link>
          }
        >
          It may have been deleted.
        </EmptyState>
      </WithSelectionBar>
    );
  return (
    <section className="flex flex-col gap-4">
      <nav
        // On a phone the top of the page names the library already.
        className={`text-caption text-text-muted ${kind === 'shelf' && two && shelf ? 'max-lg:hidden' : ''}`}
        aria-label="Breadcrumb"
      >
        {kind === 'shelf' && two && shelf ? (
          <Link
            to="/"
            search={{ whose: library }}
            className="hover:text-text hover:underline"
            // (Not the page one is on, though its address starts the same.)
            activeOptions={{ exact: true, includeSearch: true }}
          >
            {LIBRARY_NAMES[library]}
          </Link>
        ) : (
          <Link
            to="/"
            search={{ view: LISTS[kind].view }}
            className="hover:text-text hover:underline"
          >
            {LISTS[kind].name}
          </Link>
        )}
      </nav>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-title">
            {name ?? '…'}{' '}
            {books.data && <span className="font-normal text-text-muted">· {count}</span>}
          </h2>
          {shelf && (two || shelf.shared) && (
            <p
              className="flex items-center gap-1.5 text-caption text-text-muted"
              data-testid="shelf-sharing"
            >
              {shelf.shared ? (
                <Users size={16} strokeWidth={1.75} className="flex-none" aria-hidden />
              ) : (
                <Lock size={16} strokeWidth={1.75} className="flex-none" aria-hidden />
              )}
              {shelfSharedLine(shelf) ?? 'Only you see it'}
            </p>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {kind === 'shelf' && shelf && !choosing && (
            <Link to="/" search={{ add: id }} className="btn btn-sm" data-choose>
              <Plus size={18} aria-hidden /> Choose from library
            </Link>
          )}
          {kind !== 'series' && <SortSelect />}
          <FilterButton />
          <span className="flex items-center gap-2">
            <LayoutToggle />
            <SelectButton />
            {/* Only once it's known whose it is, and so what the words are. */}
            {shelf && shelf.canChange !== false && !choosing && (
              <MenuButton label="More for this shelf" icon={<Ellipsis size={22} />}>
                {(close) => (
                  <>
                    <button
                      role="menuitem"
                      type="button"
                      onClick={() => (close(), setRenaming(true))}
                    >
                      <Pencil size={20} strokeWidth={1.75} /> Rename
                    </button>
                    <div className="divider !my-1" />
                    <button
                      role="menuitem"
                      type="button"
                      className="danger"
                      onClick={() => (close(), setConfirm(true))}
                    >
                      <Trash2 size={20} strokeWidth={1.75} /> Delete shelf
                    </button>
                  </>
                )}
              </MenuButton>
            )}
          </span>
        </div>
      </div>
      {books.isPending ? (
        <PageLoading />
      ) : books.isError && !books.data ? (
        <EmptyState title="These books couldn’t be loaded">{errorMessage(books.error)}</EmptyState>
      ) : items.length ? (
        <BooksView
          items={items}
          scope={JSON.stringify({ ...query, sort })}
          series={kind === 'series'}
        />
      ) : isFiltered(search) ? (
        <NothingMatches />
      ) : kind === 'series' ? (
        <EmptyState title="No books in this series" />
      ) : kind === 'author' ? (
        <EmptyState title="No books by this author" />
      ) : (
        <EmptyState title="No books on this shelf yet">
          {shelf?.shared
            ? 'Anyone here can add shared books, here or from a book’s ⋯ menu.'
            : 'Choose some from your library, or add one from its ⋯ menu.'}
        </EmptyState>
      )}
      {books.hasNextPage && (
        <ShowMoreBooks
          loading={books.isFetchingNextPage}
          onClick={() => void books.fetchNextPage()}
        />
      )}
      <BookSelectionBar
        total={books.isPlaceholderData ? 0 : count}
        all={(current) =>
          items.length === count && !books.isPlaceholderData
            ? Promise.resolve(items)
            : everyBook({ ...query, sort }, current)
        }
        shelf={shelf}
      />
      <Dialog
        open={confirm && !!shelf}
        onClose={() => setConfirm(false)}
        title="Delete this shelf?"
        footer={
          <>
            <span className="flex-1" />
            <button type="button" className="btn" onClick={() => setConfirm(false)}>
              Keep it
            </button>
            <button
              type="button"
              className="btn btn-danger-outline"
              onClick={() => del.mutate()}
              disabled={del.isPending}
            >
              Delete
            </button>
          </>
        }
      >
        <p className="muted">{deleteShelfText(shelf ?? {})}</p>
      </Dialog>
      {kind === 'shelf' && (
        <ShelfNameDialog
          shelf={{ id, name: name ?? '' }}
          open={renaming && !!shelf}
          onClose={() => setRenaming(false)}
        />
      )}
    </section>
  );
}

/** Where each kind of page is listed */
const LISTS = {
  author: { view: 'authors', name: 'Authors' },
  series: { view: 'series', name: 'Series' },
  shelf: { view: 'shelves', name: 'Shelves' },
} as const;

function SeriesView() {
  const series = useQuery({ queryKey: qk.series, queryFn: api.series });
  if (series.isPending) return <PageLoading />;
  if (series.isError)
    return (
      <EmptyState title="The series couldn’t be loaded">{errorMessage(series.error)}</EmptyState>
    );
  const items = series.data.items;
  if (!items.length) return <EmptyState title="No series yet" />;
  return (
    <section className="flex flex-col gap-2" aria-labelledby="series-h">
      <h2 id="series-h" className="text-title">
        Series <span className="font-normal text-text-muted">· {items.length}</span>
      </h2>
      <div className="-mx-4 grid gap-x-8 sm:grid-cols-2 xl:grid-cols-3">
        {items.map((s) => (
          <SeriesRow key={s.name} series={s} />
        ))}
      </div>
    </section>
  );
}

/** A series, to open. The filters that are on go along. */
function SeriesRow({ series }: { series: Series }) {
  return (
    <Link
      to="/"
      search={({ has, lacks, audience, by }) => ({
        has,
        lacks,
        audience,
        by,
        series: series.name,
      })}
      className="row"
    >
      <span className="lead">
        <ListOrdered size={20} strokeWidth={1.75} aria-hidden />
      </span>
      <span className="grow">
        <span className="truncate">{series.name}</span>
      </span>
      <span className="trail">{plural(series.bookCount, 'book')}</span>
    </Link>
  );
}

function AuthorsView() {
  const authors = useQuery({ queryKey: qk.authors, queryFn: api.authors });
  if (authors.isPending) return <PageLoading />;
  const items = authors.data?.items ?? [];
  if (!items.length) return <EmptyState title="No authors yet" />;
  // Group by first letter of the surname-ish sort key (last word).
  const groups = new Map<string, typeof items>();
  for (const a of [...items].sort((x, y) => sortName(x.name).localeCompare(sortName(y.name)))) {
    const k = sortName(a.name).charAt(0).toUpperCase() || '#';
    groups.set(k, [...(groups.get(k) ?? []), a]);
  }
  return (
    <section className="flex flex-col gap-2" aria-labelledby="authors-h">
      <h2 id="authors-h" className="text-title">
        Authors <span className="font-normal text-text-muted">· {items.length}</span>
      </h2>
      <div className="grid gap-x-8 sm:grid-cols-2 xl:grid-cols-3">
        {[...groups.entries()].map(([letter, list]) => (
          <div key={letter} className="break-inside-avoid">
            <p className="group-label !pb-1">{letter}</p>
            <div className="-mx-4">
              {list.map((a) => (
                <Link key={a.id} to="/" search={{ author: a.id }} className="row">
                  <span className="lead">
                    <User size={20} strokeWidth={1.75} />
                  </span>
                  <span className="grow truncate">{a.name}</span>
                  <span className="trail">{plural(a.bookCount, 'book')}</span>
                </Link>
              ))}
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}

function sortName(name: string) {
  const parts = name.trim().split(/\s+/);
  return parts.length > 1 ? parts[parts.length - 1] + ' ' + parts.slice(0, -1).join(' ') : name;
}

function ShelvesView({ whose }: { whose?: ShelfLibrary }) {
  const shelves = useQuery({ queryKey: qk.shelves, queryFn: api.shelves });
  const home = useQuery(libraryHomeOptions);
  const two = hasTwoLibraries(home.data, shelves.data);
  const [creating, setCreating] = useState(false);
  const navigate = useNavigate();
  if (shelves.isPending) return <PageLoading />;
  if (shelves.isError)
    return (
      <EmptyState title="Your shelves couldn’t be loaded">{errorMessage(shelves.error)}</EmptyState>
    );
  return (
    <div className="flex flex-col gap-8">
      {shelfGroups(shelves.data, whose).map((group, i) => (
        <section
          key={group.whose}
          className="flex flex-col gap-4"
          aria-labelledby={`shelves-${group.whose}`}
        >
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 id={`shelves-${group.whose}`} className="text-title">
              {two ? LIBRARY_NAMES[group.whose] : group.title}{' '}
              <span className="font-normal text-text-muted">
                · {plural(group.shelves.length, 'shelf', 'shelves')}
              </span>
            </h2>
            {i === 0 && (
              <button type="button" className="btn btn-sm" onClick={() => setCreating(true)}>
                <Plus size={18} /> New shelf
              </button>
            )}
          </div>
          {group.shelves.length === 0 ? (
            <EmptyState
              title={group.whose === 'shared' ? 'No shared shelves yet' : 'No shelves yet'}
            >
              {group.whose === 'shared'
                ? 'Everyone here sees a shared shelf, and can put shared books on it.'
                : 'Make a shelf, then add books to it here or from a book’s ⋯ menu.'}
            </EmptyState>
          ) : (
            <div className="-mx-4 grid sm:grid-cols-2">
              {group.shelves.map((s) => (
                <Link key={s.id} to="/" search={{ shelf: s.id }} className="row">
                  <span className="lead">
                    {s.shared ? (
                      <Users size={20} strokeWidth={1.75} />
                    ) : (
                      <LibraryIcon size={20} strokeWidth={1.75} />
                    )}
                  </span>
                  <span className="grow">
                    <span className="truncate">{s.name}</span>
                    {s.madeBy && (
                      <span className="truncate text-caption text-text-muted">
                        Made by {s.madeBy.name}
                      </span>
                    )}
                  </span>
                  <span className="trail">
                    {plural(s.bookCount, 'book')} <ChevronRight size={18} />
                  </span>
                </Link>
              ))}
            </div>
          )}
        </section>
      ))}
      <ShelfNameDialog
        open={creating}
        library={whose}
        onClose={() => setCreating(false)}
        onCreated={(id) => void navigate({ to: '/', search: { shelf: id } })}
      />
    </div>
  );
}

/** Name a new shelf and, when others are here, say which library it's for. Or rename `shelf`. */
export function ShelfNameDialog({
  shelf,
  library = 'mine',
  onlyMine,
  open,
  onClose,
  onCreated,
}: {
  shelf?: { id: string; name: string };
  /** What is chosen at first */
  library?: ShelfLibrary;
  /** For a book that can't go on a shared shelf */
  onlyMine?: boolean;
  open: boolean;
  onClose: () => void;
  onCreated?: (id: string) => void;
}) {
  const [name, setName] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const old = shelf?.name ?? '';
  const [whose, setWhose] = useState<ShelfLibrary>('mine');
  const home = useQuery(libraryHomeOptions);
  const shelves = useQuery({ queryKey: qk.shelves, queryFn: api.shelves });
  // (A server from before shared shelves doesn't list any, not even none.)
  const choose = !shelf && !onlyMine && !!home.data?.hasOtherPeople && !!shelves.data?.shared;
  useEffect(() => {
    if (!open) return;
    setName(old);
    setErr(null);
    setWhose(library);
  }, [open, old, library]);
  const qc = useQueryClient();
  const say = useSnack();
  const create = useMutation({
    mutationFn: () =>
      shelf
        ? api.renameShelf(shelf.id, name.trim())
        : api.createShelf(name.trim(), choose && whose === 'shared'),
    onSuccess: (s) => {
      void qc.invalidateQueries({ queryKey: ['library'] });
      onClose();
      if (shelf) return say(`Renamed to “${s.name}”.`);
      say(`Made the shelf “${s.name}”.`);
      onCreated?.(s.id);
    },
    onError: (e) => setErr(errorMessage(e)),
  });
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={shelf ? 'Rename shelf' : 'New shelf'}
      footer={
        <>
          <span className="flex-1" />
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button
            type="submit"
            form="new-shelf"
            className="btn btn-primary"
            disabled={create.isPending}
          >
            {shelf ? 'Save' : 'Make shelf'}
          </button>
        </>
      }
    >
      <form
        id="new-shelf"
        className="flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (!name.trim()) return setErr('Give the shelf a name.');
          create.mutate();
        }}
      >
        <div className="field">
          <label htmlFor="shelf-name">Name</label>
          <input
            id="shelf-name"
            className="input"
            value={name}
            onChange={(e) => (setName(e.target.value), setErr(null))}
            aria-invalid={!!err}
            placeholder="Books about the sea"
          />
          {err && <p className="err">{err}</p>}
        </div>
        {choose && (
          <div className="field">
            <span id="shelf-library">Library</span>
            <Segmented
              label="Library"
              value={whose}
              onChange={setWhose}
              options={(['mine', 'shared'] as const).map((w) => ({
                value: w,
                label: SHELF_LIBRARIES[w].name,
              }))}
            />
            <p className="text-caption text-text-muted" role="status">
              {SHELF_LIBRARIES[whose].hint}
            </p>
          </div>
        )}
      </form>
    </Dialog>
  );
}

// ---------------------------------------------------------------------------------------------
function SearchResults({ q }: { q: string }) {
  const selection = useBookSelection();
  const { reach, narrow, ready, library } = useSearchReach();
  const filtered = isFiltered(libraryRoute.useSearch());
  const setSearch = useSetSearch();
  const navigate = useNavigate({ from: '/' });
  const within = JSON.stringify([q, narrow]);
  const res = useInfiniteQuery({
    queryKey: [...qk.search(q, narrow), 'pages'],
    queryFn: ({ pageParam }) =>
      api.search({ q, limit: 30, transcripts: 'true', passageBooksOffset: pageParam, ...narrow }),
    enabled: ready,
    initialPageParam: 0,
    getNextPageParam: (_page, pages) => {
      const next = pages.length * PASSAGE_BOOK_PAGE_SIZE;
      return next < pages[0].passageTotalsByBook.length ? next : undefined;
    },
    placeholderData: keepPreviousData,
  });
  const pages = res.data?.pages;
  const data = pages?.[0];

  const groups = useMemo(() => {
    if (!data || !pages) return [];
    const byBook = new Map<string, Passage[]>();
    for (const p of data.passages) {
      const passages = byBook.get(p.bookId);
      if (passages) passages.push(p);
      else byBook.set(p.bookId, [p]);
    }
    const totals = new Map(data.passageTotalsByBook.map((t) => [t.bookId, t.total]));
    const summaries = new Map(data.books.map((b) => [b.id, b]));
    const order = new Set<string>();
    if (data.passageBooks) {
      for (const page of pages) {
        for (const book of page.passageBooks ?? []) {
          order.add(book.id);
          summaries.set(book.id, book);
        }
      }
    } else {
      // Older servers return ids and counts. Fetch details only for the groups on screen.
      for (const id of byBook.keys()) order.add(id);
      for (const id of totals.keys()) order.add(id);
    }
    return [...order].slice(0, pages.length * PASSAGE_BOOK_PAGE_SIZE).map((bookId) => {
      const passages = byBook.get(bookId) ?? [];
      return {
        bookId,
        book: summaries.get(bookId),
        title: passages[0]?.bookTitle ?? '',
        passages,
        total: totals.get(bookId) ?? passages.length,
      };
    });
  }, [data, pages]);

  const search = { q, transcripts: 'true' as const, ...narrow };
  const matching = useQuery({
    queryKey: [...qk.search(q, narrow), 'selection'],
    queryFn: () => api.searchBooks({ ...search, limit: 1 }),
    enabled: !!selection?.state.active && !!data && !res.isPlaceholderData,
  });
  const older = matching.error instanceof ApiError && matching.error.code === 'server_too_old';
  const legacyIds = older && data ? searchResultIds(data) : undefined;
  const count = res.isPlaceholderData ? 0 : (matching.data?.total ?? legacyIds?.size ?? 0);
  const bar = (
    <BookSelectionBar
      total={count}
      allNote={SEARCH_SELECT_ALL_NOTE}
      all={async (current) =>
        legacyIds
          ? (await everyBook({}, current)).filter((book) => legacyIds.has(book.id))
          : loadBookPages((offset, limit) => api.searchBooks({ ...search, offset, limit }), current)
      }
    />
  );
  if (res.isPending)
    return (
      <>
        <PageLoading />
        {bar}
      </>
    );
  if (!data)
    return (
      <>
        <EmptyState title="Search didn’t work">{errorMessage(res.error)}</EmptyState>
        {bar}
      </>
    );
  const textTotal = data.passageTotalsByBook.reduce((s, t) => s + t.total, 0);
  const libraryName = library ? LIBRARY_NAMES[library] : '';
  if (!data.books.length && !textTotal) {
    const where =
      reach === 'shelf' ? ' on this shelf' : reach === 'library' ? ` in ${libraryName}` : '';
    return (
      <>
        <EmptyState
          icon={<Search size={26} />}
          title={`Nothing matches “${q}”${where}${filtered ? ' with these filters' : ''}`}
          action={
            <div className="flex flex-wrap justify-center gap-2">
              {filtered && (
                <button type="button" className="btn" onClick={() => setSearch(unfiltered)}>
                  Clear filters
                </button>
              )}
              {reach !== 'all' && (
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={() =>
                    void navigate({ search: (s) => ({ ...s, in: 'all' }), replace: true })
                  }
                >
                  Search everywhere
                </button>
              )}
            </div>
          }
        >
          Try another word, or check the spelling. Search looks in titles, authors and the text of
          your ebooks.
        </EmptyState>
        {bar}
      </>
    );
  }
  return (
    <div
      className={`flex max-w-[920px] flex-col gap-2 ${res.isPlaceholderData ? 'opacity-60' : ''}`}
      data-testid="search-results"
    >
      {bar}
      {matching.isError && !older && (
        <button
          type="button"
          className="btn btn-sm btn-text self-start"
          onClick={() => void matching.refetch()}
        >
          Try loading the result count again
        </button>
      )}
      {!!data.series?.length && (
        <section aria-labelledby="found-series-h">
          <h2 id="found-series-h" className="group-label">
            Series
          </h2>
          <div className="-mx-4 grid lg:grid-cols-2">
            {data.series.map((s) => (
              <SeriesRow key={s.name} series={s} />
            ))}
          </div>
        </section>
      )}
      {data.books.length > 0 && (
        <section aria-labelledby="books-h">
          <div className="flex items-center justify-between">
            <h2 id="books-h" className="group-label">
              {searchBooksHeading(data.books.length, count)}
            </h2>
            <SelectButton />
          </div>
          <BookSelectionOrder items={data.books} scope={within}>
            <div className="-mx-4 grid lg:grid-cols-2">
              {data.books.map((b) => (
                <BookListRow
                  key={b.id}
                  book={b}
                  // (Its series may be what was found, and nothing else about it.)
                  series={data.series?.some((s) => b.series && sameSeries(s.name, b.series.name))}
                />
              ))}
            </div>
          </BookSelectionOrder>
        </section>
      )}
      {textTotal > 0 && (
        <section aria-labelledby="text-h">
          <div className="flex items-center justify-between">
            <h2 id="text-h" className="group-label">
              In the text · {textTotal}
            </h2>
            {!data.books.length && <SelectButton />}
          </div>
          <BookSelectionOrder
            scope={within}
            items={groups.flatMap((group) => (group.book ? [group.book] : []))}
          >
            <div className="flex flex-col gap-4">
              {groups.map((g) => (
                <PassageGroup
                  key={`${within}:${g.bookId}`}
                  q={q}
                  group={g}
                  pendingSearch={res.isPlaceholderData}
                />
              ))}
              {res.isFetchNextPageError && (
                <p className="text-caption text-text-muted">More books couldn’t be loaded.</p>
              )}
              {res.hasNextPage && (
                <button
                  type="button"
                  className="btn btn-sm btn-text self-start"
                  disabled={res.isFetching || res.isPlaceholderData}
                  onClick={() => void res.fetchNextPage()}
                  data-more-books
                >
                  {res.isFetchingNextPage ? 'Loading…' : 'Show more books'}
                </button>
              )}
            </div>
          </BookSelectionOrder>
        </section>
      )}
    </div>
  );
}

/** A transcript hit: plays the audiobook from a few seconds before the words. */
function AudioPassage({ passage: p, book }: { passage: Passage; book?: BookSummary }) {
  const navigate = useNavigate();
  const say = useSnack();
  const startMs = Math.max(0, (p.audioMs ?? 0) - 3000);
  return (
    <button
      type="button"
      className="flex w-full gap-3 px-4 py-3 text-left hover:bg-surface-2"
      data-testid="audio-passage"
      onClick={async () => {
        try {
          await audio.load(p.editionId, { startMs, autoplay: true });
          await navigate({ to: '/listen/$editionId', params: { editionId: p.editionId } });
        } catch (e) {
          say(errorMessage(e, 'The audiobook couldn’t be loaded.'));
        }
      }}
      aria-label={`Play ${book?.title ?? 'the audiobook'} from ${clock(startMs)}`}
    >
      <Headphones
        size={18}
        className="mt-0.5 flex-none text-text-muted"
        strokeWidth={1.75}
        aria-hidden
      />
      <span className="min-w-0 flex-1">
        <span
          className="block text-body [&_mark]:font-semibold"
          dangerouslySetInnerHTML={{ __html: '…' + safeSnippet(p.snippet) + '…' }}
        />
        <span className="mt-0.5 block text-caption text-text-muted">
          Audiobook · {clock(p.audioMs ?? 0)}
          {p.chapterLabel ? ` · ${p.chapterLabel}` : ''}
        </span>
      </span>
    </button>
  );
}

function PassageGroup({
  q,
  group,
  pendingSearch,
}: {
  q: string;
  group: { bookId: string; book?: BookSummary; title: string; passages: Passage[]; total: number };
  pendingSearch: boolean;
}) {
  const say = useSnack();
  const [loading, setLoading] = useState(false);
  const [opened, setOpened] = useState<{ passages: Passage[]; total: number }>();
  const detail = useQuery({
    queryKey: qk.book(group.bookId),
    queryFn: () => api.book(group.bookId),
    enabled: !group.book && !pendingSearch,
    staleTime: 60_000,
  });
  const b = group.book ?? detail.data;
  const passages = opened?.passages ?? group.passages;
  const total = opened?.total ?? group.total;
  const more = total - passages.length;
  const title = (
    <>
      {b ? (
        <Cover book={b} variant="thumb" size="sm" className="w-7" />
      ) : (
        <span className="skeleton h-[42px] w-7" />
      )}
      <span className="min-w-0 flex-1">
        <span className="block truncate text-body-strong">{group.title || b?.title}</span>
        {b && (
          <span className="block truncate text-caption text-text-muted">
            {authorLine(b.authors)}
          </span>
        )}
      </span>
      <span className="text-caption text-text-muted">{plural(total, 'passage')}</span>
    </>
  );
  const titleClass = 'flex items-center gap-3 border-b border-border px-4 py-3 hover:bg-surface-2';
  return (
    <div className="card overflow-hidden">
      {b ? (
        <BookControl book={b} className={titleClass}>
          {title}
        </BookControl>
      ) : (
        <Link to="/books/$bookId" params={{ bookId: group.bookId }} className={titleClass}>
          {title}
        </Link>
      )}
      <ul className="flex flex-col">
        {passages.map((p, i) => (
          <li key={`${p.editionId}-${p.href}-${p.para}-${i}`}>
            {p.audioMs != null ? (
              <AudioPassage passage={p} book={b} />
            ) : (
              <Link
                to="/read/$editionId"
                params={{ editionId: p.editionId }}
                search={{ href: p.href, q: p.snippet }}
                className="flex gap-3 px-4 py-3 hover:bg-surface-2"
                data-testid="passage"
              >
                <Quote
                  size={18}
                  className="mt-0.5 flex-none text-text-muted"
                  strokeWidth={1.75}
                  aria-hidden
                />
                <span className="min-w-0 flex-1">
                  <span
                    className="block text-body [&_mark]:font-semibold"
                    dangerouslySetInnerHTML={{ __html: '…' + safeSnippet(p.snippet) + '…' }}
                  />
                  <span className="mt-0.5 block text-caption text-text-muted">
                    {p.chapterLabel}
                  </span>
                </span>
              </Link>
            )}
          </li>
        ))}
      </ul>
      {more > 0 && (
        <button
          type="button"
          className="flex w-full items-center gap-2 border-t border-border px-4 py-3 text-left text-[15px] font-medium text-primary hover:bg-surface-2"
          disabled={loading || pendingSearch}
          onClick={async () => {
            setLoading(true);
            try {
              const previous = opened?.passages ?? [];
              const found = await api.search({
                q,
                bookId: group.bookId,
                limit: opened ? 30 : 30 + passages.length,
                offset: previous.length,
                transcripts: 'true',
              });
              const items = [...previous, ...found.passages];
              const count = found.passageTotalsByBook[0]?.total ?? 0;
              setOpened({ passages: items, total: Math.max(items.length, count) });
            } catch (err) {
              say(errorMessage(err, 'The passages couldn’t be loaded.'));
            } finally {
              setLoading(false);
            }
          }}
        >
          {loading ? 'Loading…' : passages.length ? 'Show more passages' : 'Show passages'}
        </button>
      )}
    </div>
  );
}
