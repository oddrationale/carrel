import type { BookSummary } from '@carrel/client';
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactElement,
} from 'react';
import {
  Animated,
  RefreshControl,
  useWindowDimensions,
  View,
  type FlatList,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from 'react-native';

import type { BookList } from '@/api/library';
import { atOf, offsetAbove, offsetAfter, offsetInLayout, offsetOf } from '@/offline/library';
import { isTop, type At, type Layout } from '@/offline/library-view';
import { useTheme } from '@/theme/ThemeProvider';

import { useBookSelection } from './BookSelection';
import { BookRow } from './BookRow';
import { BookTile, tileHeight } from './BookTile';
import { LETTER_STRIP_WIDTH, LetterStrip, letterStripHeight } from './LetterStrip';
import { useBookFacts } from './useBookFacts';

/** What is new waits while a finger or its swing moves the list. Another list doesn't. */
export function useStill(list: BookList) {
  const [moving, setMoving] = useState(false);
  const [shown, setShown] = useState(list);
  const holds = moving && list.fromPhone && shown.fromPhone && shown.scope === list.scope;
  if (list.fromPhone && shown !== list && !holds) setShown(list);
  return { list: holds ? shown : list, setMoving };
}

type Row = readonly (BookSummary | undefined)[];
const NONE: BookList['items'] = [];
const NO_LETTERS: BookList['letters'] = new Map();
const VIEWABILITY = { itemVisiblePercentThreshold: 15, minimumViewTime: 80 };

/**
 * Books as covers or as a list, under whatever is above them on the page. It stays at the books one is looking at
 * when others come or go, when what is above grows, and when the layout changes.
 */
export function BookGrid({
  books,
  onShown,
  setMoving,
  layout,
  volumes = false,
  header,
  empty,
  y,
  top = 0,
  pinned = 0,
  foot = 0,
  opensAt,
  onAt,
  onRefresh,
}: {
  /** None: only what is above them. */
  books: BookList | null;
  onShown: (indexes: number[]) => void;
  setMoving: (moving: boolean) => void;
  layout: Layout;
  /** They are one series: says which volume each is. */
  volumes?: boolean;
  header?: ReactElement;
  empty?: ReactElement;
  /** How far down the page is, for what lies over it. */
  y?: Animated.Value;
  /** The room at the top for what lies over it, and how much of that stays there. */
  top?: number;
  pinned?: number;
  foot?: number;
  /** Where it opens, if not at the top. Another place is another grid (`key`). */
  opensAt?: At;
  onAt?: (at: At) => void;
  onRefresh?: () => Promise<unknown>;
}) {
  const { width, fontScale } = useWindowDimensions();
  const { colors } = useTheme();
  const selection = useBookSelection();
  const facts = useBookFacts();
  const list = useRef<FlatList<Row>>(null);
  const items = books?.items ?? NONE;
  const total = books?.total ?? 0;
  const scope = books?.scope;
  // Only for a long list.
  const letters = !books || total < 30 || books.letters.size < 2 ? NO_LETTERS : books.letters;
  const right = letters.size ? LETTER_STRIP_WIDTH + 4 : 16;
  const columns = layout === 'list' ? 1 : Math.max(3, Math.floor((width - 16 - right) / 150));
  const tile = Math.floor((width - 16 - right - 12 * (columns - 1)) / columns);
  // Every row is as tall as the tallest can be, so a letter can be jumped to without drawing what's above.
  const row =
    layout === 'list'
      ? Math.max(76, 16 + Math.ceil(68 * fontScale))
      : tileHeight(tile, fontScale, !!books?.hasSharedBy) + 16;
  const rows = useMemo(() => {
    const out: Row[] = [];
    for (let i = 0; i < items.length; i += columns) out.push(items.slice(i, i + columns));
    return out;
  }, [items, columns]);

  const [above, setAbove] = useState(header ? null : 0);
  /** Where the first book is right under what stays at the top. */
  const start = Math.max(0, top + (above ?? 0) - pinned);
  const [height, setHeight] = useState(0);
  const offset = useRef(0);
  const to = useCallback((next: number) => {
    offset.current = next;
    list.current?.scrollToOffset({ offset: next, animated: false });
  }, []);

  // Where one left off, as soon as the page is long enough for it. (Someone who starts to look around stays.)
  const [opening, setOpening] = useState(opensAt && !isTop(opensAt) ? opensAt : null);
  const content = useRef(0);
  const open = useCallback(() => {
    if (!opening || above === null || !height) return;
    const next = offsetOf(opening, start);
    if (content.current - height < next) return;
    to(next);
    setOpening(null);
  }, [opening, above, height, start, to]);
  useEffect(open, [open]);
  useEffect(() => {
    if (!opening) return;
    const timer = setTimeout(() => setOpening(null), 8000);
    return () => clearTimeout(timer);
  }, [opening]);

  const was = useRef({ scope, items, row, columns, layout, start });
  useLayoutEffect(() => {
    const before = was.current;
    was.current = { scope, items, row, columns, layout, start };
    if (opening) return;
    const at = atOf(offset.current, before.start);
    if (!at.inBooks) {
      const next = offsetAbove(offset.current, before.start, start);
      if (next !== offset.current) to(next);
      return;
    }
    let { y: down } = at;
    // (Another order or filter: from the first book.)
    if (before.scope !== scope) down = 0;
    else if (before.row !== row || before.columns !== columns)
      down = offsetInLayout(down, before, { row, columns });
    else if (before.items !== items)
      // Books that come or go above don't move what is on screen.
      down = offsetAfter(before.items, items, { offset: down, row, columns });
    const next = start + down;
    if (next !== offset.current) to(next);
  }, [scope, items, row, columns, layout, start, opening, to]);

  // (What lies over the page can still be where the grid before this one had it, and a finger on that one.)
  useLayoutEffect(() => {
    y?.setValue(0);
    return () => setMoving(false);
  }, [y, setMoving]);

  // The letters, where there is room for them under what is above the books.
  const strip = letterStripHeight(letters.size);
  const [roomy, setRoomy] = useState(false);
  const hasRoom = useCallback(
    (at: number) => at >= start || height - foot - Math.max(pinned, start + pinned - at) >= strip,
    [start, height, foot, pinned, strip],
  );
  const showsLetters = letters.size > 0 && (header ? roomy : true);
  useEffect(() => {
    setRoomy(hasRoom(offset.current));
  }, [hasRoom, items, opening]);

  const onScroll = (e: NativeSyntheticEvent<NativeScrollEvent>) => {
    if (opening) return;
    const now = Math.max(0, e.nativeEvent.contentOffset.y);
    offset.current = now;
    onAt?.(atOf(now, start));
    if (header && hasRoom(now) !== roomy) setRoomy(!roomy);
  };

  // (The list keeps the function it was made with.)
  const seen = useRef({ onShown, columns });
  useEffect(() => {
    seen.current = { onShown, columns };
  });
  const onViewableItemsChanged = useCallback(
    ({ viewableItems }: { viewableItems: { index?: number | null }[] }) => {
      const { columns: n, onShown: tell } = seen.current;
      tell(
        viewableItems.flatMap(({ index }) =>
          index == null ? [] : Array.from({ length: n }, (_, i) => index * n + i),
        ),
      );
    },
    [],
  );

  const renderItem = useCallback(
    ({ item }: { item: Row }) => (
      <View
        style={{
          height: row,
          flexDirection: 'row',
          gap: 12,
          paddingLeft: layout === 'list' ? 0 : 16,
          paddingRight: layout === 'list' && right > 16 ? LETTER_STRIP_WIDTH - 8 : 0,
        }}
      >
        {item.map((book, i) =>
          !book ? (
            <View
              // eslint-disable-next-line react/no-array-index-key
              key={i}
              accessible={false}
              className="rounded-md bg-surface-2"
              style={{
                width: layout === 'list' ? undefined : tile,
                flex: layout === 'list' ? 1 : undefined,
                height: row - 16,
              }}
            />
          ) : layout === 'list' ? (
            <View key={book.id} className="flex-1">
              <BookRow book={book} facts={facts(book)} volume={volumes} selectable />
            </View>
          ) : (
            <BookTile key={book.id} book={book} width={tile} volume={volumes} selectable />
          ),
        )}
      </View>
    ),
    [row, tile, layout, right, facts, volumes],
  );
  const [refreshing, setRefreshing] = useState(false);

  return (
    <View className="flex-1" onLayout={(e) => setHeight(e.nativeEvent.layout.height)}>
      <Animated.FlatList<Row>
        ref={list as never}
        // (Not shown at the top first when it opens further down.)
        style={{ opacity: opening && books ? 0 : 1 }}
        extraData={selection?.state}
        data={rows}
        keyExtractor={(r, i) => `${i}:${r[0]?.id ?? ''}`}
        getItemLayout={(_d, index) => ({
          length: row,
          offset: top + (above ?? 0) + row * index,
          index,
        })}
        onScroll={
          y
            ? Animated.event([{ nativeEvent: { contentOffset: { y } } }], {
                useNativeDriver: true,
                listener: onScroll,
              })
            : onScroll
        }
        scrollEventThrottle={16}
        onScrollBeginDrag={() => {
          setOpening(null);
          setMoving(true);
        }}
        onScrollEndDrag={(e) => {
          if (!e.nativeEvent.velocity?.y) setMoving(false);
        }}
        onMomentumScrollEnd={() => setMoving(false)}
        onContentSizeChange={(_w, h) => {
          content.current = h;
          open();
        }}
        onViewableItemsChanged={onViewableItemsChanged}
        viewabilityConfig={VIEWABILITY}
        renderItem={renderItem}
        ListHeaderComponent={
          header ? (
            <View onLayout={(e) => setAbove(e.nativeEvent.layout.height)}>{header}</View>
          ) : undefined
        }
        ListEmptyComponent={books ? empty : undefined}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{
          paddingTop: top,
          paddingBottom: foot + 24,
        }}
        showsVerticalScrollIndicator={!letters.size}
        initialNumToRender={8}
        refreshControl={
          onRefresh ? (
            <RefreshControl
              refreshing={refreshing}
              onRefresh={() => {
                setRefreshing(true);
                void onRefresh().finally(() => setRefreshing(false));
              }}
              progressViewOffset={top}
              colors={[colors.primary]}
              progressBackgroundColor={colors.surface}
            />
          ) : undefined
        }
      />
      {showsLetters ? (
        <LetterStrip
          letters={[...letters.keys()]}
          low={!!header}
          onLetter={(l) => {
            const at = letters.get(l);
            if (at == null || at >= total) return;
            setOpening(null);
            to(start + Math.floor(at / columns) * row);
          }}
        />
      ) : null}
    </View>
  );
}
