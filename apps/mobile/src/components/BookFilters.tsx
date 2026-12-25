import {
  filterChips,
  FORMAT_NAMES,
  FORMAT_ORDER,
  isFiltered,
  unfiltered,
  wishFor,
  withWish,
  type LibrarySearch,
} from '@carrel/client';
import { useState, type ReactNode } from 'react';
import { ScrollView, useWindowDimensions, View } from 'react-native';

import { useHome } from '@/api/library';
import { useSession } from '@/session/SessionProvider';

import { Button } from './Button';
import { Chip } from './Chip';
import { useLibraries } from './LibrariesSheet';
import { Segmented } from './Segmented';
import { Sheet } from './Sheet';
import { Text } from './Text';

interface Props {
  search: LibrarySearch;
  onChange: (next: LibrarySearch) => void;
}

/** What narrows the books one is looking at, beyond the place one is in. Not for in a list: see `FilterSheet`. */
export function FilterButton({ search, onChange }: Props) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Chip label="Filter" icon="filter" onPress={() => setOpen(true)} />
      <FilterSheet
        visible={open}
        onClose={() => setOpen(false)}
        search={search}
        onChange={onChange}
      />
    </>
  );
}

/**
 * It can't be in a list itself, also not above the books there: a filter can take away so much of the page that its
 * place is far off screen, and Android then closes it.
 */
export function FilterSheet({
  visible,
  onClose,
  search,
  onChange,
}: Props & { visible: boolean; onClose: () => void }) {
  const { height } = useWindowDimensions();
  const home = useHome().data;
  const me = useSession().session?.user.id;
  const { two } = useLibraries();
  // What some book here has, and what is filtered by already.
  const formats = FORMAT_ORDER.filter(
    (f) => home?.formats?.includes(f) || wishFor(search, f) !== 'any',
  );
  const people = home?.sharing?.filter((p) => p.id !== me) ?? [];
  return (
    <Sheet
      visible={visible}
      onClose={onClose}
      title="Filter books"
      closeButton={false}
      footer={
        <View className="flex-1 flex-row justify-between gap-3">
          <Button
            label="Clear all"
            variant="text"
            disabled={!isFiltered(search)}
            onPress={() => onChange(unfiltered(search))}
          />
          <Button label="Done" variant="primary" onPress={onClose} />
        </View>
      }
    >
      <ScrollView style={{ maxHeight: height * 0.6 }} contentContainerClassName="gap-4 px-6">
        {formats.map((f) => (
          <View key={f} className="gap-1">
            <Text variant="caption" muted>
              {FORMAT_NAMES[f]}
            </Text>
            <Segmented
              label={FORMAT_NAMES[f]}
              value={wishFor(search, f)}
              onChange={(wish) => onChange(withWish(search, f, wish))}
              items={[
                { value: 'any', label: 'Any' },
                { value: 'has', label: 'Has' },
                { value: 'lacks', label: 'Hasn’t' },
              ]}
            />
          </View>
        ))}
        {/* (In the shared library everyone sees everything, and its people are above the books.) */}
        {two && search.whose !== 'shared' ? (
          <View className="gap-1">
            <Text variant="caption" muted>
              Shared with
            </Text>
            <Segmented
              label="Shared with"
              value={search.audience ?? 'any'}
              onChange={(v) => onChange({ ...search, audience: v === 'any' ? undefined : v })}
              items={[
                { value: 'any', label: 'Anyone' },
                { value: 'private', label: 'Only you' },
                { value: 'everyone', label: 'Everyone' },
              ]}
            />
          </View>
        ) : null}
        {two && !search.whose && people.length ? (
          <View className="gap-2">
            <Text variant="caption" muted>
              Added by
            </Text>
            <View className="flex-row flex-wrap gap-2">
              {[
                { id: undefined, name: 'Anyone' },
                ...(me ? [{ id: me, name: 'You' }] : []),
                ...people,
              ].map((p) => (
                <Chip
                  key={p.id ?? ''}
                  label={p.name}
                  selected={search.by === p.id}
                  onPress={() => onChange({ ...search, by: p.id })}
                />
              ))}
            </View>
          </View>
        ) : null}
      </ScrollView>
    </Sheet>
  );
}

/** In place of books, when the filters leave none. */
export function NoneMatch({ search, onChange }: Props) {
  return (
    <View className="gap-3 px-4 pt-4">
      <Text variant="heading">No books match these filters</Text>
      <Button label="Clear filters" onPress={() => onChange(unfiltered(search))} />
    </View>
  );
}

/** The filters that are on, each with a way to take it off. */
export function FilterChips({ search, onChange, children }: Props & { children?: ReactNode }) {
  const people = useHome().data?.sharing;
  const me = useSession().session?.user.id;
  const on = filterChips(search, me, people);
  if (!on.length && !children) return null;
  return (
    <View className="flex-row flex-wrap items-center gap-2 px-4 pb-3" accessibilityLabel="Filters">
      {on.map((chip) => (
        <Chip
          key={chip.label}
          label={chip.label}
          hint={`Remove filter: ${chip.label}`}
          closes
          selected
          onPress={() => onChange(chip.without)}
        />
      ))}
      {on.length > 1 ? (
        <Button
          size="sm"
          variant="text"
          label="Clear all"
          onPress={() => onChange(unfiltered(search))}
        />
      ) : null}
      {children}
    </View>
  );
}
