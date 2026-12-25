import {
  hasTwoLibraries,
  LIBRARY_NAMES,
  viewSearch,
  type LibrarySearch,
  type Place,
  type SavedView,
  type Shelf,
} from '@carrel/client';
import type { ReactNode } from 'react';
import { Pressable, ScrollView, useWindowDimensions, View } from 'react-native';

import { useHome, useLibraryLists, useShelfLists } from '@/api/library';
import { plural } from '@/lib/format';
import { useLibraryView } from '@/offline/hooks';
import { useTheme } from '@/theme/ThemeProvider';

import { Icon } from './Icon';
import { Sheet } from './Sheet';
import { Text } from './Text';

/** The shelves of a group that show until one asks for all of them: enough that both libraries are in sight. */
const SHOWN = 6;
const NONE: Shelf[] = [];
const NO_VIEWS: SavedView[] = [];

/** The two libraries and their shelves. With nobody else on the server and nothing shared there is only one. */
export function useLibraries() {
  const home = useHome().data;
  const [{ others }] = useLibraryView();
  const shelves = useShelfLists().data;
  return {
    // (Without a connection it isn't known who else is there: then as it was.)
    two: hasTwoLibraries(
      { hasOtherPeople: home?.hasOtherPeople ?? others, sharing: home?.sharing },
      shelves,
    ),
    own: shelves?.items ?? NONE,
    shared: shelves?.shared ?? NONE,
    total: home?.total,
    ownCount: home?.ownCount,
    sharedCount: home?.sharing?.reduce((n, p) => n + p.bookCount, 0),
  };
}

function Row({
  label,
  count,
  current,
  inset,
  children,
  onPress,
}: {
  label: string;
  count: number | undefined;
  current: boolean;
  inset?: boolean;
  /** A button beside the row, over its right end */
  children?: ReactNode;
  onPress: () => void;
}) {
  const { colors } = useTheme();
  return (
    <View className="mx-3 flex-row">
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ selected: current }}
        accessibilityLabel={[label, count !== undefined && plural(count, 'book')]
          .filter(Boolean)
          .join(', ')}
        onPress={onPress}
        android_ripple={{ color: colors['surface-2'] }}
        className={`min-h-12 flex-1 flex-row items-center gap-3 rounded-md py-2 pr-3 ${inset ? 'pl-11' : 'pl-3'}`}
        style={current ? { backgroundColor: colors.tonal } : undefined}
      >
        {inset ? null : <Icon name="library" size={20} color={colors.text} />}
        <Text
          className="min-w-0 flex-1"
          numberOfLines={1}
          style={{ fontWeight: current ? '600' : children ? '500' : '400' }}
        >
          {label}
        </Text>
        {count === undefined ? null : (
          <Text variant="caption" muted>
            {String(count)}
          </Text>
        )}
      </Pressable>
      {children}
    </View>
  );
}

/** Where books are found: opened from the name at the top of the Library tab. */
export function LibrariesSheet({
  visible,
  place,
  saved,
  onGo,
  onClose,
}: {
  visible: boolean;
  place: Place;
  /** The view one is in */
  saved?: string;
  onGo: (to: LibrarySearch) => void;
  onClose: () => void;
}) {
  const { height } = useWindowDimensions();
  const { colors } = useTheme();
  const { two, own, shared, total, ownCount, sharedCount } = useLibraries();
  const [{ folded, opened, views: kept }, set] = useLibraryView();
  const views = useLibraryLists().lists ? kept : NO_VIEWS;
  const toggle = (list: string[], key: string) =>
    list.includes(key) ? list.filter((k) => k !== key) : [...list, key];

  const heading = (key: string, title: string) => {
    const isFolded = folded.includes(key);
    return (
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: !isFolded }}
        onPress={() => set({ folded: toggle(folded, key) })}
        android_ripple={{ color: colors['surface-2'] }}
        className="mx-3 min-h-12 flex-row items-center gap-3 rounded-md px-3"
      >
        <Icon
          name={isFolded ? 'chevronRight' : 'chevronDown'}
          size={20}
          color={colors['text-muted']}
        />
        <Text variant="body-strong" className="min-w-0 flex-1" numberOfLines={1}>
          {title}
        </Text>
      </Pressable>
    );
  };

  /** A library by its name, or all shelves under a heading. */
  const group = (
    key: 'mine' | 'shared' | 'shelves',
    title: string,
    shelves: Shelf[],
    books?: number,
  ) => {
    const isFolded = folded.includes(key);
    const all = opened.includes(key);
    const current = (id: string) => place.kind === 'shelf' && place.id === id;
    // (A row that opens the rest takes the room of a shelf, so it never stands for only one.)
    const long = shelves.length > SHOWN + 1;
    // The shelf one is on shows, folded or past the first ones.
    const shown = shelves.filter(
      (s, i) => current(s.id) || (!isFolded && (all || !long || i < SHOWN)),
    );
    return (
      <View className="pt-3">
        {key === 'shelves' ? (
          heading(key, title)
        ) : (
          <Row
            label={title}
            count={books}
            current={place.kind === key}
            onPress={() => onGo({ whose: key })}
          >
            {shelves.length ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={`Shelves in ${title}`}
                accessibilityState={{ expanded: !isFolded }}
                onPress={() => set({ folded: toggle(folded, key) })}
                android_ripple={{ color: colors['surface-2'], borderless: true }}
                className="h-12 w-12 items-center justify-center"
              >
                <Icon
                  name={isFolded ? 'chevronRight' : 'chevronDown'}
                  size={20}
                  color={colors['text-muted']}
                />
              </Pressable>
            ) : (
              <View className="w-12" />
            )}
          </Row>
        )}
        {shown.map((s) => (
          <Row
            key={s.id}
            inset
            label={s.name}
            count={s.bookCount}
            current={current(s.id)}
            onPress={() => onGo({ shelf: s.id })}
          />
        ))}
        {long && !isFolded ? (
          <Pressable
            accessibilityRole="button"
            onPress={() => set({ opened: toggle(opened, key) })}
            android_ripple={{ color: colors['surface-2'] }}
            className="mx-3 min-h-12 justify-center rounded-md pl-11 pr-3"
          >
            <Text tone="primary">{all ? 'Show fewer' : `Show all ${shelves.length}`}</Text>
          </Pressable>
        ) : null}
      </View>
    );
  };

  return (
    <Sheet visible={visible} onClose={onClose} title={two ? 'Libraries' : 'Library'}>
      <ScrollView style={{ maxHeight: height * 0.62 }}>
        <Row
          label={LIBRARY_NAMES.all}
          count={total}
          current={place.kind === 'all'}
          onPress={() => onGo({})}
        />
        {two ? (
          <>
            {group('mine', LIBRARY_NAMES.mine, own, ownCount)}
            {group('shared', LIBRARY_NAMES.shared, shared, sharedCount)}
          </>
        ) : own.length ? (
          group('shelves', 'Shelves', own)
        ) : null}
        {views.length ? (
          <View className="pt-3">
            {heading('views', 'Views')}
            {views
              .filter((v) => !folded.includes('views') || v.id === saved)
              .map((v) => (
                <Row
                  key={v.id}
                  inset
                  label={v.name}
                  count={undefined}
                  current={v.id === saved}
                  onPress={() => onGo(viewSearch(v))}
                />
              ))}
          </View>
        ) : null}
      </ScrollView>
    </Sheet>
  );
}
