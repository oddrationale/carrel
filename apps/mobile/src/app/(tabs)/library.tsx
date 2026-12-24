import {
  allShelves,
  ApiError,
  filterQuery,
  isFiltered,
  isFrontPage,
  LIBRARY_NAMES,
  loadBookPages,
  placeName,
  placeOf,
  sameView,
  searchResultIds,
  SEARCH_SELECT_ALL_NOTE,
  unfiltered,
  type BookSummary,
  type LibrarySearch,
} from '@carrel/client';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { router, useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useRef, useState, type ReactElement, type ReactNode } from 'react';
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

import { useAway, useBookList, useHome, useLibraryLists, useShelfLists } from '@/api/library';
import { useQueryKey, useRunsServer } from '@/api/queries';
import { FilterButton, FilterChips } from '@/components/BookFilters';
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
import { LibraryFoot } from '@/components/LibraryNote';
import { SearchResults, useLibrarySearch, type Narrow } from '@/components/LibrarySearch';
import { PhoneBooks } from '@/components/PhoneBooks';
import { SearchField } from '@/components/SearchField';
import { Segmented } from '@/components/Segmented';
import { addBooksTo, ShelfMenu, ShelfSeenBy } from '@/components/ShelfMenu';
import { Text } from '@/components/Text';
import { useLibraryView, useOffline } from '@/offline/hooks';
import { TOP, type Left } from '@/offline/library-view';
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
          <Button label="Add books" onPress={() => router.push('/sources')} />
        )}
      </View>
    </View>
  );
}

const BAR = 64;
/** Under the bar's upper part, and the search field under it. */
const TITLE = 52;
const TUCK = 28;
const SEARCH = 64;
/** So far down the title is in the bar, and the search field right under it. */
const LIFT = TITLE - TUCK;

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
  /** Without shelves or a second library there is nothing to open. */
  onOpen?: () => void;
  y: Animated.Value;
  actions?: ReactNode;
  children: ReactNode;
}) {
  const insets = useSafeAreaInsets();
  const { colors } = useTheme();
  const moved = y.interpolate({
    inputRange: [0, LIFT],
    outputRange: [0, -LIFT],
    extrapolate: 'clamp',
  });
  const lift = y.interpolate({ inputRange: [8, LIFT], outputRange: [0, 1], extrapolate: 'clamp' });
  const sink = y.interpolate({ inputRange: [0, 16], outputRange: [1, 0], extrapolate: 'clamp' });
  const chevron = (size: number) =>
    onOpen ? <Icon name="chevronDown" size={size} color={colors['text-muted']} /> : null;
  return (
    <View pointerEvents="box-none" style={{ position: 'absolute', top: 0, left: 0, right: 0 }}>
      <Animated.View
        style={{
          backgroundColor: colors.bg,
          paddingTop: insets.top + BAR - TUCK,
          transform: [{ translateY: moved }],
        }}
      >
        <Animated.View style={{ height: TITLE, opacity: sink, marginRight: actions ? 56 : 0 }}>
          <Pressable
            accessibilityRole={onOpen ? 'button' : 'header'}
            accessibilityLabel={name}
            accessibilityHint={onOpen && 'Shows your libraries and shelves'}
            disabled={!onOpen}
            onPress={onOpen}
            className="flex-row items-center gap-2 self-start px-4"
          >
            <Text
              variant="display"
              numberOfLines={1}
              className="shrink"
              style={large ? undefined : { fontSize: 26, lineHeight: 40 }}
            >
              {name}
            </Text>
            {chevron(24)}
          </Pressable>
        </Animated.View>
        <View style={{ height: SEARCH }}>{children}</View>
        <Animated.View className="h-px bg-border" style={{ opacity: lift, marginTop: -1 }} />
      </Animated.View>
      <View
        pointerEvents="box-none"
        className="absolute left-0 right-0 flex-row items-center px-1"
        style={{ top: insets.top, height: BAR }}
      >
        <Animated.View
          style={{ flex: 1, opacity: lift }}
          // (The large one says it.)
          importantForAccessibility="no-hide-descendants"
          pointerEvents="none"
        >
          <View className="ml-3 flex-row items-center gap-1.5">
            <Text variant="bar-title" numberOfLines={1} className="shrink">
              {name}
            </Text>
            {chevron(20)}
          </View>
        </Animated.View>
        {actions}
      </View>
    </View>
  );
}

/** Opens where one left it, for each person. */
export default function LibraryScreen() {
  const { phone } = useSession();
  return <Library key={phone.userId} />;
}

function Library() {
  const insets = useSafeAreaInsets();
  const { client, session, phone } = useSession();
  const qc = useQueryClient();
  const key = useQueryKey();
  const [view, set] = useLibraryView();
  const { search } = view;
  const home = useHome();
  const data = home.data;
  const { lists } = useLibraryLists();
  const away = useAway();
  const libraries = useLibraries();
  const { two } = libraries;
  const shelves = useShelfLists();
  const onPhone = useOffline().books().length > 0;
  const me = session?.user.id;
  const selection = useBookSelection();
  useBookSelectionBack();
  const y = useRef(new Animated.Value(0)).current;

  // ----- Where one is
  /** Where one came from since Carrel was opened, for Back. */
  const [trail, setTrail] = useState<Left[]>([]);
  /** How far down one was when the search began. */
  const beforeSearch = useRef(TOP);
  const go = (next: LibrarySearch, at = TOP) => {
    beforeSearch.current = TOP;
    set({ search: next, at });
  };
  /** Another place. The filters are of the one that is left. */
  const goTo = (to: LibrarySearch) => {
    if (sameView(search, to)) return;
    const left = { search, at: phone.view.now.at };
    setTrail((t) => [...t.slice(-9), left]);
    go(to);
  };
  const change = (next: LibrarySearch) => set({ search: next });
  const place = placeOf(search, libraries);
  const shelf = place.kind === 'shelf' ? place.id : undefined;
  const thisShelf = shelf ? allShelves(shelves.data).find((s) => s.id === shelf) : undefined;
  // (With only one library left, all of it.)
  const whose = shelf || !two ? undefined : search.whose;
  const [libraryOpen, setLibraryOpen] = useState(false);

  // Carrel doesn't open on a shelf that has been deleted since, nor on a search that has nobody to ask.
  const [opened, setOpened] = useState<LibrarySearch | undefined>(() =>
    isFrontPage(search) && !view.at.inBooks ? undefined : search,
  );
  const shelfGone = !!shelf && !!shelves.data && !shelves.isFetching && !thisShelf;
  if (opened && opened !== search) setOpened(undefined);
  useEffect(() => {
    if (!opened) return;
    if (shelfGone) go({});
    else if (opened.q && away) {
      setText('');
      go({ ...opened, q: undefined, in: undefined });
    }
  }, [opened, shelfGone, away]); // eslint-disable-line react-hooks/exhaustive-deps

  const others = data?.hasOtherPeople;
  useEffect(() => {
    if (others !== undefined && others !== phone.view.now.others) set({ others });
  }, [others, phone, set]);

  // ----- Searching
  const [text, setText] = useState(search.q ?? '');
  const searchFor = useCallback(
    (words: string) => {
      const { q: before, in: reach, ...rest } = phone.view.now.search;
      if (words === (before ?? '')) return;
      set(
        words
          ? { search: { ...rest, in: reach, q: words }, at: TOP }
          : { search: rest, at: beforeSearch.current },
      );
    },
    [phone, set],
  );
  const type = (next: string) => {
    // (Not later: the books go with the first letter.)
    if (next.trim() && !text.trim()) beforeSearch.current = phone.view.now.at;
    setText(next);
    // (At once: the books are back with it.)
    if (!next.trim()) searchFor('');
  };
  useEffect(() => {
    const timer = setTimeout(() => searchFor(text.trim()), 250);
    return () => clearTimeout(timer);
  }, [text, searchFor]);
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
  const result = useLibrarySearch(q, narrow);
  const found = result.data?.pages[0];
  const everywhere = { ...narrow, q, transcripts: 'true' as const };
  const matching = useQuery({
    queryKey: [key, 'search', q, narrow, 'selection'],
    queryFn: () => client.searchBooks({ ...everywhere, limit: 1 }),
    enabled: !!q && !!selection?.state.active && !!found && !result.isPlaceholderData,
    retry: (count, error) =>
      count < 1 && !(error instanceof ApiError && error.code === 'server_too_old'),
  });
  const older = matching.error instanceof ApiError && matching.error.code === 'server_too_old';
  const legacyIds = older && found ? searchResultIds(found) : undefined;
  const count = result.isPlaceholderData ? 0 : (matching.data?.total ?? legacyIds?.size ?? 0);

  // ----- The books
  const filtered = !!lists && isFiltered(search);
  const sharing = data?.sharing ?? [];
  const people = [
    ...sharing.filter((p) => p.id !== me),
    ...sharing.filter((p) => p.id === me).map((p) => ({ ...p, name: 'You' })),
  ];
  const query = {
    sort: view.sort,
    ...(shelf ? { shelf } : {}),
    ...(whose ? { whose } : {}),
    ...(lists
      ? filterQuery(search, me, whose)
      : whose === 'shared' && search.by
        ? { sharedBy: search.by }
        : {}),
  };
  const asked = useBookList(query, !!data);
  const { list: books, setMoving } = useStill(asked);

  const back = () => {
    if (text) return type('');
    const last = trail.at(-1);
    if (!last) return;
    setTrail(trail.slice(0, -1));
    go(last.search, last.at);
    setText(last.search.q ?? '');
  };
  const goesBack = !!text || trail.length > 0;
  const latest = useRef(back);
  useEffect(() => {
    latest.current = back;
  });
  const selecting = !!selection?.state.active;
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
    return Promise.all([
      qc.invalidateQueries({ queryKey: [key, 'library-home'] }),
      qc.invalidateQueries({ queryKey: [key, 'search'] }),
    ]);
  };

  const chips =
    place.kind === 'all' || !two ? (
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerClassName="gap-2 px-4 pb-2"
      >
        {onPhone ? <Chip label="On this phone" onPress={() => router.push('/downloads')} /> : null}
        <Chip label="Shelves" onPress={() => router.push('/shelves')} />
        {lists && data?.hasSeries ? (
          <Chip label="Series" onPress={() => router.push('/series')} />
        ) : null}
        <Chip label="Authors" onPress={() => router.push('/authors')} />
      </ScrollView>
    ) : null;

  let header: ReactElement;
  let shows = false;
  if (text.trim() && away)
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
        {q ? <SearchResults q={q} result={result} count={count} /> : null}
        {matching.isError && !older ? (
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
        {chips}
        <EmptyLibrary trash={data.trashCount} />
      </>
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
    const front = place.kind === 'all' || (!two && !shelf);
    header = (
      <>
        <HelpedNote />
        {chips}
        {home.isError && !lists && onPhone ? (
          <Text variant="caption" muted className="px-4 pt-2" accessibilityLiveRegion="polite">
            Your server can’t be reached now. What is under “On this phone” still opens.
          </Text>
        ) : null}
        {front && !filtered ? (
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
                under Settings → Add books. Only you see those, until you share them.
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
                onPress={() => change({ ...search, by: p.id })}
              />
            ))}
          </ScrollView>
        ) : null}
        <BooksToolbar
          title={front ? 'All books' : thisShelf?.name}
          total={books.total}
          about={
            thisShelf && (two || thisShelf.shared) ? (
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
            <FilterButton search={search} onChange={change} />
          ) : null}
        </BooksToolbar>
        {lists ? <FilterChips search={search} onChange={change} /> : null}
        {books.failed ? (
          <BooksNotLoaded onAgain={books.tryAgain} />
        ) : books.total == null ? (
          <ActivityIndicator className="pt-10" />
        ) : null}
      </>
    );
  }

  const offer =
    opened && !text && !selecting && data?.continue[0] ? (
      <ContinueLine book={data.continue[0]} onDismiss={() => setOpened(undefined)} />
    ) : null;
  const pinned = insets.top + BAR + SEARCH;

  return (
    <View className="flex-1 bg-bg">
      <View className="flex-1">
        <BookGrid
          key={view.visit}
          books={shows ? books : null}
          onShown={asked.onShown}
          setMoving={setMoving}
          layout={view.layout}
          header={header}
          empty={
            filtered ? (
              <View className="gap-3 px-4 pt-4">
                <Text variant="heading">No books match these filters</Text>
                <Button label="Clear filters" onPress={() => change(unfiltered(search))} />
              </View>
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
                {thisShelf || whose === 'mine' ? (
                  <Button
                    label="Add books"
                    icon="plus"
                    disabled={away}
                    onPress={() => (thisShelf ? addBooksTo(thisShelf) : router.push('/sources'))}
                  />
                ) : null}
              </View>
            )
          }
          y={y}
          top={pinned + LIFT}
          pinned={pinned}
          opensAt={view.at}
          onAt={phone.view.scrolled}
          onRefresh={refresh}
        />
        <LibraryTop
          name={placeName(place, two)}
          large={!two}
          onOpen={
            two || libraries.own.length || libraries.shared.length
              ? () => setLibraryOpen(true)
              : undefined
          }
          y={y}
          actions={
            thisShelf ? (
              <ShelfMenu
                shelf={thisShelf}
                onDeleted={() => {
                  setTrail((t) => t.filter((left) => left.search.shelf !== shelf));
                  go({});
                }}
              />
            ) : undefined
          }
        >
          <SearchField value={text} onChange={type} placeholder="Search books, authors and text" />
        </LibraryTop>
      </View>
      {shows ? <BooksMissing books={books} /> : null}
      {offer}
      <LibraryFoot inTab />
      <BookSelectionBar
        total={text.trim() ? count : shows && !books.waiting ? books.total : 0}
        shelf={text.trim() ? undefined : thisShelf}
        allNote={text.trim() ? SEARCH_SELECT_ALL_NOTE : undefined}
        all={async (current) => {
          if (!text.trim()) return books.all(current);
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
      <LibrariesSheet
        visible={libraryOpen}
        place={place}
        onClose={() => setLibraryOpen(false)}
        onGo={(to) => {
          setLibraryOpen(false);
          setText('');
          goTo(to);
        }}
      />
    </View>
  );
}
