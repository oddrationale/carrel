import {
  allShelves,
  ApiError,
  filterQuery,
  goneFromView,
  isFiltered,
  isFrontPage,
  LIBRARY_NAMES,
  loadBookPages,
  placeName,
  placeOf,
  sameSeries,
  sameView,
  searchResultIds,
  SEARCH_SELECT_ALL_NOTE,
  viewChanged,
  type BookSummary,
  type LibrarySearch,
} from '@carrel/client';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { router, useFocusEffect } from 'expo-router';
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactElement,
  type ReactNode,
} from 'react';
import {
  ActivityIndicator,
  Animated,
  BackHandler,
  Pressable,
  ScrollView,
  useWindowDimensions,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import {
  useAway,
  useBookList,
  useHome,
  useLibraryLists,
  useSeriesList,
  useShelfLists,
} from '@/api/library';
import { useQueryKey, useRunsServer } from '@/api/queries';
import { renewLibrary } from '@/api/renew';
import { FilterChips, FilterSheet, NoneMatch } from '@/components/BookFilters';
import { BookGrid, useStill } from '@/components/BookGrid';
import { useBookSelection, useBookSelectionBack } from '@/components/BookSelection';
import { BookSelectionBar } from '@/components/BookSelectionBar';
import { BooksMissing, BooksNotLoaded, BooksToolbar } from '@/components/BooksToolbar';
import { BookTile } from '@/components/BookTile';
import { Button } from '@/components/Button';
import { Chip } from '@/components/Chip';
import { ContinueLine } from '@/components/ContinueLine';
import { HelpedNote } from '@/components/HelpedNote';
import { Icon } from '@/components/Icon';
import { LibrariesSheet, useLibraries } from '@/components/LibrariesSheet';
import { LibraryFoot, useAwayLine } from '@/components/LibraryNote';
import {
  PhoneSearchResults,
  SearchResults,
  useLibrarySearch,
  type Narrow,
} from '@/components/LibrarySearch';
import { PhoneBooks } from '@/components/PhoneBooks';
import { SaveViewButton, useDeleteView, useKeepViews, ViewMenu } from '@/components/SavedViews';
import { SearchField } from '@/components/SearchField';
import { Segmented } from '@/components/Segmented';
import { addBooksTo, ShelfMenu, ShelfSeenBy } from '@/components/ShelfMenu';
import { Text } from '@/components/Text';
import { useLibraryView, useOffline, useViewKeeper } from '@/offline/hooks';
import { hasPlaces, isTop, type Left } from '@/offline/library-view';
import { useSession } from '@/session/SessionProvider';
import { useTheme } from '@/theme/ThemeProvider';

function Shelf({ books, showProgress }: { books: BookSummary[]; showProgress?: boolean }) {
  const width = Math.floor((useWindowDimensions().width - 32 - 24) / 3);
  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      contentContainerClassName="gap-3 px-4"
    >
      {books.map((b) => (
        <BookTile key={b.id} book={b} width={width} showProgress={showProgress} selectable />
      ))}
    </ScrollView>
  );
}

function SectionHeader({ title }: { title: string }) {
  return (
    <Text variant="heading" accessibilityRole="header" className="px-4 pb-3 pt-4">
      {title}
    </Text>
  );
}

/** Without the server, or before it has answered: what is here can be opened, whatever the network does. */
function OnlyThePhone({
  ended,
  looking,
  onAgain,
}: {
  ended: boolean;
  looking: boolean;
  onAgain: () => void;
}) {
  return (
    <>
      <SectionHeader title="On this phone" />
      <PhoneBooks />
      <View className="gap-3 px-4 pt-5">
        <Text variant="caption" muted>
          {ended
            ? 'You have to sign in again to see the rest of your library. The books on this phone still open.'
            : looking
              ? 'Looking for the rest of your library…'
              : 'Your server can’t be reached now, so the rest of your library isn’t shown.'}
        </Text>
        {ended ? (
          <Button label="Sign in again" onPress={() => router.push('/sign-in')} />
        ) : (
          <Button label="Try again" loading={looking} onPress={onAgain} />
        )}
      </View>
    </>
  );
}

function EmptyLibrary({ trash }: { trash: number | undefined }) {
  const runsServer = useRunsServer();
  return (
    <View className="gap-1 px-4 pt-8">
      <Text variant="heading">Your library is empty</Text>
      <Text muted>
        {trash
          ? `${trash === 1 ? '1 book is' : `${trash} books are`} in the trash.`
          : runsServer
            ? 'Add EPUBs, PDFs or audiobooks that you have, or put them in a watched folder on your server.'
            : 'Add EPUBs, PDFs or audiobooks that you have.'}
      </Text>
      <View className="pt-3">
        {trash ? (
          <Button label="Open the trash" onPress={() => router.push('/trash')} />
        ) : (
          <Button label="Upload books" onPress={() => router.push('/sources')} />
        )}
      </View>
    </View>
  );
}

const TITLE = 56;
const SEARCH = 64;

/** What stays at the top: the name of the place, which opens the libraries, and the search field. */
function LibraryTop({
  name,
  large,
  onOpen,
  y,
  actions,
  children,
}: {
  name: string;
  /** Short enough for the large title. */
  large: boolean;
  /** Without shelves, views or a second library there is nothing to open. */
  onOpen?: () => void;
  y: Animated.Value;
  actions?: ReactNode;
  children: ReactNode;
}) {
  const insets = useSafeAreaInsets();
  const { colors } = useTheme();
  const line = y.interpolate({ inputRange: [0, 16], outputRange: [0, 1], extrapolate: 'clamp' });
  return (
    <View className="absolute left-0 right-0 top-0 bg-bg" style={{ paddingTop: insets.top }}>
      <View className="flex-row items-center pr-1" style={{ height: TITLE }}>
        <View className="min-w-0 flex-1">
          <Pressable
            accessibilityRole={onOpen ? 'button' : 'header'}
            accessibilityLabel={name}
            accessibilityHint={onOpen && 'Shows your libraries, shelves and views'}
            disabled={!onOpen}
            onPress={onOpen}
            className="min-h-12 flex-row items-center gap-2 self-start px-4"
          >
            <Text
              variant="display"
              numberOfLines={1}
              className="shrink"
              style={large ? undefined : { fontSize: 26, lineHeight: 40 }}
            >
              {name}
            </Text>
            {onOpen ? <Icon name="chevronDown" size={24} color={colors['text-muted']} /> : null}
          </Pressable>
        </View>
        {actions}
      </View>
      <View style={{ height: SEARCH }}>{children}</View>
      <Animated.View className="h-px bg-border" style={{ opacity: line, marginTop: -1 }} />
    </View>
  );
}

/** Opens where one left it, for each person. */
export default function LibraryScreen() {
  const { phone } = useSession();
  return <Library key={phone.userId} />;
}

/** `phone.view` says where in it one is, or, where books are chosen for a shelf, the view beside it. */
export function Library() {
  const insets = useSafeAreaInsets();
  const { client, session, phone } = useSession();
  const qc = useQueryClient();
  const key = useQueryKey();
  const [view, set] = useLibraryView();
  const keeper = useViewKeeper();
  const { search } = view;
  const home = useHome();
  const data = home.data;
  const { lists, state } = useLibraryLists();
  const away = useAway();
  const awayLine = useAwayLine();
  const libraries = useLibraries();
  const { two } = libraries;
  const shelves = useShelfLists();
  const onPhone = useOffline().books().length > 0;
  const me = session?.user.id;
  const selection = useBookSelection();
  useBookSelectionBack();
  /** The shelf that books are being chosen for: then this is only for that. (The library underneath stays as it is.) */
  const target = keeper === phone.view ? undefined : selection?.destination?.shelf;
  const y = useRef(new Animated.Value(0)).current;

  // ----- Where one is
  /** Where one came from since Carrel was opened, for Back. */
  const [trail, setTrail] = useState<Left[]>([]);
  /** Another place. The filters are of the one that is left. */
  const goTo = (to: LibrarySearch) => {
    if (sameView(search, to)) return;
    const left = { search, at: keeper.now.at };
    setTrail((t) => [...t.slice(-9), left]);
    keeper.go(to);
  };
  const change = keeper.narrow;
  const place = placeOf(search, libraries);
  useKeepViews();
  // (They are part of the library: not shown after the sign-in has ended either.)
  const saved = lists ? view.views.find((v) => v.id === search.saved) : undefined;
  const shelf = search.shelf?.toLowerCase();
  const { author, series } = lists ? search : {};
  const thisShelf = shelf ? allShelves(shelves.data).find((s) => s.id === shelf) : undefined;
  // (With only one library left, all of it.)
  const whose = two || saved ? search.whose : undefined;
  const [libraryOpen, setLibraryOpen] = useState(false);
  const [filtering, setFiltering] = useState(false);

  // Carrel doesn't open on a shelf that has been deleted since. Nor on a search that nobody can answer, not even the
  // copy of the library on this phone: that is offered again later.
  const [opened, setOpened] = useState<LibrarySearch | undefined>(() =>
    isFrontPage(search) && !view.at.inBooks ? undefined : search,
  );
  const shelfGone = !!shelf && !!shelves.data && !shelves.isFetching && !thisShelf;
  if (opened && opened !== search) setOpened(undefined);
  useEffect(() => {
    if (!opened) return;
    // (A saved view of it stays, and says that the shelf has gone.)
    if (shelfGone && !opened.saved) keeper.go({});
    else if (opened.q && away && !lists) keeper.postpone();
  }, [opened, shelfGone, away, lists, keeper]);

  const others = data?.hasOtherPeople;
  useEffect(() => {
    if (others !== undefined && others !== keeper.now.others) set({ others });
  }, [others, keeper, set]);

  // ----- Searching
  const { text } = view;
  const q = text.trim() ? (search.q ?? '') : '';

  const library = shelf
    ? thisShelf && (thisShelf.shared ? ('shared' as const) : ('mine' as const))
    : whose;
  const here = shelf ? 'shelf' : whose ? 'library' : 'all';
  // (A server that is too old for the copy of the library can't narrow a search either.)
  const reaches = lists
    ? [
        ...(shelf ? [{ value: 'shelf' as const, label: 'This shelf' }] : []),
        ...(library && two ? [{ value: 'library' as const, label: LIBRARY_NAMES[library] }] : []),
        { value: 'all' as const, label: 'Everywhere' },
      ]
    : [];
  const reach = reaches.find((r) => r.value === search.in)?.value ?? here;
  const searchedPlace: Narrow =
    reach === 'library' && library
      ? { whose: library }
      : reach === 'shelf' && shelf
        ? { shelf }
        : {};
  // The filters hold wherever one searches.
  const narrow: Narrow = lists
    ? { ...searchedPlace, ...filterQuery(search, me, searchedPlace.whose) }
    : {};
  // Without the server, the copy on this phone is searched: it knows titles, authors and series.
  const local = away && lists;
  const scope = JSON.stringify(narrow);
  const onlyHere = useMemo(
    () => (local && q ? local.search(q, JSON.parse(scope) as Narrow) : undefined),
    [local, q, scope],
  );
  const result = useLibrarySearch(local ? '' : q, narrow);
  const found = result.data?.pages[0];
  const everywhere = { ...narrow, q, transcripts: 'true' as const };
  const matching = useQuery({
    queryKey: [key, 'search', q, narrow, 'selection'],
    queryFn: () => client.searchBooks({ ...everywhere, limit: 1 }),
    enabled: !!q && !local && !!selection?.state.active && !!found && !result.isPlaceholderData,
    retry: (count, error) =>
      count < 1 && !(error instanceof ApiError && error.code === 'server_too_old'),
  });
  const older = matching.error instanceof ApiError && matching.error.code === 'server_too_old';
  const legacyIds = older && found ? searchResultIds(found) : undefined;
  const asked = result.isPlaceholderData ? 0 : (matching.data?.total ?? legacyIds?.size ?? 0);
  const count = local ? (onlyHere?.books.length ?? 0) : asked;

  // ----- The books
  const filtered = !!lists && isFiltered(search);
  const sharing = data?.sharing ?? [];
  const people = [
    ...sharing.filter((p) => p.id !== me),
    ...sharing.filter((p) => p.id === me).map((p) => ({ ...p, name: 'You' })),
  ];
  const sort = (saved && (search.sort ?? saved.sort)) ?? view.sort;
  const query = {
    // (A series has an order of its own.)
    ...(series === undefined ? { sort } : { series }),
    ...(author ? { author } : {}),
    ...(shelf ? { shelf } : {}),
    ...(whose ? { whose } : {}),
    ...(lists
      ? filterQuery(search, me, whose)
      : whose === 'shared' && search.by
        ? { sharedBy: search.by }
        : {}),
  };
  // When Carrel opens at the top of the front page, that is drawn first, and the books below it right after.
  const [topFirst, setTopFirst] = useState(isFrontPage(search) && isTop(view.at));
  useEffect(() => {
    const frame = requestAnimationFrame(() => setTopFirst(false));
    return () => cancelAnimationFrame(frame);
  }, []);
  const listed = useBookList(query, !!data && !topFirst);
  const { list: books, setMoving } = useStill(listed);

  const authors = useMemo(() => (author ? lists?.authors().items : undefined), [author, lists]);
  const allSeries = useSeriesList();
  // (What the copy on this phone doesn't have may only be new.)
  const gone =
    saved && lists && (!state.behind || away)
      ? goneFromView(saved.filters, {
          me,
          shelves: allShelves(shelves.data),
          authors,
          series: allSeries,
          people: sharing,
        })
      : undefined;
  const askDeleteView = useDeleteView(({ id }) => {
    setTrail((t) => t.filter((left) => left.search.saved !== id));
    if (keeper.now.search.saved === id) keeper.go({});
  });
  /** Where a view, or what is left of one, looks for its books. */
  const parts = [
    thisShelf?.name,
    authors?.find((a) => a.id === author)?.name,
    series === undefined
      ? undefined
      : (allSeries?.find((s) => sameSeries(s.name, series))?.name ?? series),
  ].filter((part) => part !== undefined);

  const back = () => {
    if (text) return keeper.type('');
    const last = trail.at(-1);
    if (!last) return;
    setTrail(trail.slice(0, -1));
    keeper.go(last.search, last.at);
  };
  const goesBack = !!text || trail.length > 0;
  const latest = useRef(back);
  useEffect(() => {
    latest.current = back;
  });
  const selecting = !!selection?.state.active && !target;
  useFocusEffect(
    useCallback(() => {
      if (!goesBack || selecting) return;
      const handler = BackHandler.addEventListener('hardwareBackPress', () => {
        latest.current();
        return true;
      });
      return () => handler.remove();
    }, [goesBack, selecting]),
  );

  const refresh = () => {
    phone.catalog.refreshNow();
    return renewLibrary(qc, key);
  };

  const chips =
    place.kind === 'all' || !two ? (
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerClassName="gap-2 px-4 pb-2"
      >
        {target ? null : (
          <>
            {onPhone ? (
              <Chip label="On this phone" onPress={() => router.push('/downloads')} />
            ) : null}
            <Chip label="Shelves" onPress={() => router.push('/shelves')} />
          </>
        )}
        {lists && data?.hasSeries ? (
          <Chip label="Series" onPress={() => router.push('/series')} />
        ) : null}
        <Chip label="Authors" onPress={() => router.push('/authors')} />
      </ScrollView>
    ) : null;

  const { unanswered } = view;
  const again =
    unanswered && !away ? (
      <View className="flex-row px-4 pb-3">
        <Chip
          icon="search"
          label={`Search for “${unanswered.q}”`}
          onPress={() => keeper.go({ ...search, ...unanswered })}
        />
      </View>
    ) : null;

  const choosing = target ? (
    <View className="gap-1 px-4 pb-3 pt-1">
      <Text variant="heading" accessibilityRole="header">
        {`Choose books for ${target.name}`}
      </Text>
      {target.shared ? (
        <Text variant="caption" muted>
          Everyone here sees this shelf. You’ll be asked before anything of yours is shared.
        </Text>
      ) : null}
    </View>
  ) : null;

  let header: ReactElement;
  let shows = false;
  if (text.trim() && away && !local)
    header = (
      <View className="gap-1 px-4 pt-4">
        <Text variant="heading">Search needs a connection</Text>
        <Text muted>Your server can’t be reached now.</Text>
      </View>
    );
  else if (text.trim())
    header = (
      <>
        {reaches.length > 1 ? (
          <Segmented
            className="mx-4 mb-2"
            label="Search in"
            value={reach}
            onChange={(v) => change({ ...search, in: v === here || v === 'shelf' ? undefined : v })}
            items={reaches}
          />
        ) : null}
        {lists ? <FilterChips search={search} onChange={change} /> : null}
        {onlyHere ? (
          <PhoneSearchResults key={`${q} ${scope}`} q={q} found={onlyHere} search={search} />
        ) : q && !local ? (
          <SearchResults q={q} result={result} count={count} search={search} />
        ) : null}
        {matching.isError && !older && !local ? (
          <Button
            size="sm"
            variant="text"
            label="Try loading the result count again"
            onPress={() => void matching.refetch()}
          />
        ) : null}
      </>
    );
  else if (!data)
    header = (
      <>
        {chips}
        {onPhone ? (
          <OnlyThePhone
            ended={!!session?.ended}
            looking={home.isFetching}
            onAgain={() => void home.refetch()}
          />
        ) : home.isError ? (
          <View className="gap-3 px-4 pt-8">
            <Text variant="heading">Couldn’t load your library</Text>
            <Text muted>Check that your server is reachable, then pull to refresh.</Text>
            <Button label="Try again" onPress={() => home.refetch()} />
          </View>
        ) : (
          <ActivityIndicator className="pt-10" />
        )}
      </>
    );
  else if (data.total === 0)
    header = (
      <>
        <HelpedNote />
        {again}
        {chips}
        <EmptyLibrary trash={data.trashCount} />
      </>
    );
  else if (saved && gone)
    header = (
      <View className="gap-1 px-4 pt-4">
        <Text variant="heading">{saved.name}</Text>
        <Text muted>{gone}</Text>
        <View className="pt-3">
          <Button label="Delete view" disabled={away} onPress={() => askDeleteView(saved)} />
        </View>
      </View>
    );
  else if (shelfGone)
    header = (
      <View className="gap-1 px-4 pt-4">
        <Text variant="heading">This shelf isn’t here</Text>
        <Text muted>It may have been deleted.</Text>
        <View className="pt-3">
          <Button label="See all books" onPress={() => goTo({})} />
        </View>
      </View>
    );
  else {
    shows = !books.failed && books.total != null;
    const front = !search.saved && !parts.length && !shelf && (place.kind === 'all' || !two);
    header = (
      <>
        {choosing ?? <HelpedNote />}
        {again}
        {chips}
        {home.isError && !lists && onPhone ? (
          <Text variant="caption" muted className="px-4 pt-2" accessibilityLiveRegion="polite">
            Your server can’t be reached now. What is under “On this phone” still opens.
          </Text>
        ) : null}
        {front && !filtered && !target ? (
          <>
            {data.continue.length ? (
              <>
                <SectionHeader title="Continue" />
                <Shelf books={data.continue} showProgress />
              </>
            ) : null}
            {data.recentlyAdded.length ? (
              <>
                <SectionHeader title="Recently added" />
                <Shelf books={data.recentlyAdded} />
              </>
            ) : null}
            {data.ownCount === 0 ? (
              <Text variant="caption" muted className="px-4 pt-6">
                Books that people here share show up in your library. You can add your own too,
                under Settings → Upload books. Only you see those, until you share them.
              </Text>
            ) : null}
            <View className="h-4" />
          </>
        ) : null}
        {whose === 'shared' && people.length > 1 ? (
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerClassName="gap-2 px-4 pb-2"
          >
            {[{ id: undefined, name: 'Anyone' }, ...people].map((p) => (
              <Chip
                key={p.id ?? ''}
                label={p.name}
                selected={people.find((x) => x.id === search.by)?.id === p.id}
                onPress={() => change({ ...search, by: p.id, saved: undefined, sort: undefined })}
              />
            ))}
          </ScrollView>
        ) : null}
        <BooksToolbar
          title={saved?.name ?? (front ? 'All books' : parts.join(' · ') || undefined)}
          icon={saved ? 'bookmark' : undefined}
          sorts={series === undefined ? undefined : []}
          order={saved && { sort, onChange: (next) => change({ ...search, sort: next }) }}
          total={books.total}
          about={
            saved ? (
              parts.length ? (
                <Text variant="caption" muted className="px-4 pb-2">
                  {parts.join(' · ')}
                </Text>
              ) : undefined
            ) : thisShelf && (two || thisShelf.shared) ? (
              <ShelfSeenBy shelf={thisShelf} />
            ) : whose ? (
              <Text variant="caption" muted className="px-4 pb-2">
                {whose === 'mine'
                  ? 'Books you added. Others see one only if you share it.'
                  : 'Everyone here sees these books.'}
              </Text>
            ) : undefined
          }
        >
          {lists && (filtered || books.total !== 0) ? (
            <Chip label="Filter" icon="filter" onPress={() => setFiltering(true)} />
          ) : null}
        </BooksToolbar>
        {lists && (filtered || (saved && viewChanged(search, saved, sort))) ? (
          <FilterChips search={search} onChange={change}>
            <SaveViewButton search={search} view={saved} sort={sort} />
          </FilterChips>
        ) : null}
        {books.failed ? (
          <BooksNotLoaded onAgain={books.tryAgain} />
        ) : books.total == null && !topFirst ? (
          <ActivityIndicator className="pt-10" />
        ) : null}
      </>
    );
  }

  const offer =
    opened && !text && !selecting && !target && data?.continue[0] ? (
      <ContinueLine book={data.continue[0]} onDismiss={() => setOpened(undefined)} />
    ) : null;
  const pinned = insets.top + TITLE + SEARCH;

  return (
    <View className="flex-1 bg-bg">
      <View className="flex-1">
        <BookGrid
          key={view.visit}
          books={shows ? books : null}
          onShown={listed.onShown}
          setMoving={setMoving}
          layout={view.layout}
          header={header}
          empty={
            filtered ? (
              <NoneMatch search={search} onChange={change} />
            ) : (
              <View className="gap-4 px-4 pt-4">
                <Text muted>
                  {whose === 'mine'
                    ? 'No books of your own yet. Only you see the books that you add, until you share them.'
                    : whose === 'shared'
                      ? 'Nothing is shared here now.'
                      : thisShelf
                        ? 'No books on this shelf yet.'
                        : 'No books here yet.'}
                </Text>
                {(thisShelf || whose === 'mine') && !target ? (
                  <Button
                    label={thisShelf ? 'Choose from library' : 'Upload books'}
                    icon="plus"
                    disabled={away}
                    onPress={() => (thisShelf ? addBooksTo(thisShelf) : router.push('/sources'))}
                  />
                ) : null}
              </View>
            )
          }
          y={y}
          top={pinned}
          pinned={pinned}
          opensAt={view.at}
          onAt={keeper.scrolled}
          onRefresh={refresh}
        />
        <LibraryTop
          name={placeName(place, two)}
          large={!two}
          onOpen={
            hasPlaces(libraries, lists ? view : { views: [], search: {} })
              ? () => setLibraryOpen(true)
              : undefined
          }
          y={y}
          actions={
            target ? undefined : saved ? (
              <ViewMenu view={saved} onDelete={() => askDeleteView(saved)} />
            ) : thisShelf ? (
              <ShelfMenu
                shelf={thisShelf}
                onDeleted={() => {
                  setTrail((t) => t.filter((left) => left.search.shelf !== shelf));
                  keeper.go({});
                }}
              />
            ) : undefined
          }
        >
          <SearchField
            value={text}
            onChange={keeper.type}
            placeholder={
              local ? 'Search titles, authors and series' : 'Search books, authors and text'
            }
          />
        </LibraryTop>
      </View>
      {shows ? <BooksMissing books={books} /> : null}
      {offer}
      <LibraryFoot inTab={!target} />
      <BookSelectionBar
        total={text.trim() ? count : shows && !books.waiting ? books.total : 0}
        shelf={text.trim() ? undefined : thisShelf}
        bottom={target && !awayLine ? insets.bottom : 0}
        allNote={text.trim() && !local ? SEARCH_SELECT_ALL_NOTE : undefined}
        all={async (current) => {
          if (!text.trim()) return books.all(current);
          if (local) return onlyHere?.books ?? [];
          if (legacyIds)
            return (
              await loadBookPages((offset, limit) => client.books({ offset, limit }), current)
            ).filter((book) => legacyIds.has(book.id));
          return loadBookPages(
            (offset, limit) => client.searchBooks({ ...everywhere, offset, limit }),
            current,
          );
        }}
      />
      <FilterSheet
        visible={filtering}
        onClose={() => setFiltering(false)}
        search={search}
        onChange={change}
      />
      <LibrariesSheet
        visible={libraryOpen}
        place={place}
        saved={saved?.id}
        onClose={() => setLibraryOpen(false)}
        onGo={(to) => {
          setLibraryOpen(false);
          goTo(to);
        }}
      />
    </View>
  );
}
