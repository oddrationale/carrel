import {
  hasTwoLibraries,
  LIBRARY_NAMES,
  type LibrarySearch,
  type Place,
  type Shelf,
} from '@carrel/client';
import { Pressable, ScrollView, useWindowDimensions, View } from 'react-native';

import { useHome, useShelfLists } from '@/api/library';
import { plural } from '@/lib/format';
import { useLibraryView } from '@/offline/hooks';
import { useTheme } from '@/theme/ThemeProvider';

import { Icon } from './Icon';
import { Sheet } from './Sheet';
import { Text } from './Text';

/** The shelves of a group that show until one asks for all of them: enough that both libraries are in sight. */
const SHOWN = 6;
const NONE: Shelf[] = [];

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
  hint,
  count,
  current,
  inset,
  onPress,
}: {
  label: string;
  /** For screen readers, when the label is short because of what stands above it. */
  hint?: string;
  count: number | undefined;
  current: boolean;
  inset?: boolean;
  onPress: () => void;
}) {
  const { colors } = useTheme();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ selected: current }}
      accessibilityLabel={[hint ?? label, count !== undefined && plural(count, 'book')]
        .filter(Boolean)
        .join(', ')}
      onPress={onPress}
      android_ripple={{ color: colors['surface-2'] }}
      className={`mx-3 min-h-12 flex-row items-center gap-3 rounded-md py-2 pr-3 ${inset ? 'pl-11' : 'pl-3'}`}
      style={current ? { backgroundColor: colors.tonal } : undefined}
    >
      {inset ? null : <Icon name="library" size={20} color={colors.text} />}
      <Text
        className="min-w-0 flex-1"
        numberOfLines={1}
        style={{ fontWeight: current ? '600' : '400' }}
      >
        {label}
      </Text>
      {count === undefined ? null : (
        <Text variant="caption" muted>
          {String(count)}
        </Text>
      )}
    </Pressable>
  );
}

/** Where books are found: opened from the name at the top of the Library tab. */
export function LibrariesSheet({
  visible,
  place,
  onGo,
  onClose,
}: {
  visible: boolean;
  place: Place;
  onGo: (to: Pick<LibrarySearch, 'whose' | 'shelf'>) => void;
  onClose: () => void;
}) {
  const { height } = useWindowDimensions();
  const { colors } = useTheme();
  const { two, own, shared, total, ownCount, sharedCount } = useLibraries();
  const [{ folded, opened }, set] = useLibraryView();
  const toggle = (list: string[], key: string) =>
    list.includes(key) ? list.filter((k) => k !== key) : [...list, key];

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
          {isFolded && shelves.length ? (
            <Text variant="caption" muted>
              {plural(shelves.length, 'shelf', 'shelves')}
            </Text>
          ) : null}
        </Pressable>
        {key !== 'shelves' && !isFolded ? (
          <Row
            inset
            label="All books"
            hint={`All books in ${title}`}
            count={books}
            current={place.kind === key}
            onPress={() => onGo({ whose: key })}
          />
        ) : null}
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
            <Text tone="primary">{all ? 'Show fewer' : `Show all ${shelves.length} shelves`}</Text>
          </Pressable>
        ) : null}
      </View>
    );
  };

  return (
    <Sheet visible={visible} onClose={onClose} title={two ? 'Libraries' : 'Library'}>
      <ScrollView style={{ maxHeight: height * 0.62 }}>
        <Row
          label={two ? LIBRARY_NAMES.all : 'All books'}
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
      </ScrollView>
    </Sheet>
  );
}
