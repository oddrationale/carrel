import type { BookSort } from '@carrel/client';
import { useState, type ReactNode } from 'react';
import { View } from 'react-native';

import { useAway, useLibraryLists, type BookList } from '@/api/library';
import { plural } from '@/lib/format';
import { SORT_ORDERS, type LibraryView } from '@/offline/library-view';
import { useLibraryView } from '@/offline/hooks';
import { useTheme } from '@/theme/ThemeProvider';

import { useBookSelection } from './BookSelection';
import { Button, IconButton } from './Button';
import { Chip } from './Chip';
import { Icon, type IconName } from './Icon';
import { ChoiceSheet } from './Sheet';
import { Text } from './Text';

const SORTS: Record<(typeof SORT_ORDERS)[number], { label: string; chip: string }> = {
  title: { label: 'Title', chip: 'By title' },
  author: { label: 'Author', chip: 'By author' },
  added: { label: 'Recently added', chip: 'Recently added' },
  opened: { label: 'Recently opened', chip: 'Recently opened' },
};

/** Choosing several books, and back. */
export function SelectButton() {
  const away = useAway();
  const selection = useBookSelection();
  const selecting = !!selection?.state.active;
  // (While choosing for a shelf, selecting is what is being done: it ends with Cancel or Add.)
  if (selection?.destination) return null;
  return (
    <View>
      <Button
        size="sm"
        variant="text"
        label={selecting ? 'Done' : 'Select'}
        disabled={away && !selecting}
        onPress={() => (selecting ? selection.end() : selection?.dispatch({ type: 'start' }))}
      />
    </View>
  );
}

/** How many books there are, how they are shown and sorted, and a way to choose several. */
export function BooksToolbar({
  title,
  icon,
  total,
  about,
  sorts = SORT_ORDERS,
  order,
  children,
}: {
  /** What these books are, where the top of the page doesn't say it. */
  title?: string;
  icon?: IconName;
  /** Undefined: not known yet. */
  total: number | undefined;
  /** More about them, after how many there are. */
  about?: ReactNode;
  /** None: they have an order of their own. */
  sorts?: readonly BookSort[];
  /** When it isn't the one of all lists. */
  order?: { sort: BookSort; onChange: (sort: BookSort) => void };
  /** Beside the order. */
  children?: ReactNode;
}) {
  const [{ layout, sort: own }, set] = useLibraryView();
  const sort = order?.sort ?? own;
  const { late } = useLibraryLists().state;
  const { colors } = useTheme();
  const selecting = !!useBookSelection()?.state.active;
  const [sorting, setSorting] = useState(false);
  const ordered = sorts.length > 0 && total !== 0;
  return (
    <View className="pb-3">
      <View className="min-h-12 flex-row items-center pl-4 pr-1">
        <View className="min-w-0 flex-1">
          {title ? (
            <View className="flex-row items-center gap-2">
              {icon ? <Icon name={icon} size={20} color={colors['text-muted']} /> : null}
              <Text
                variant="heading"
                accessibilityRole="header"
                className="shrink"
                numberOfLines={icon ? 2 : undefined}
              >
                {title}
              </Text>
            </View>
          ) : null}
          <Text variant="caption" muted accessibilityLiveRegion="polite">
            {[total == null ? ' ' : plural(total, 'book'), late && 'Updating your library…']
              .filter(Boolean)
              .join(' · ')}
          </Text>
        </View>
        {total === 0 && !selecting ? null : <SelectButton />}
        <IconButton
          icon={layout === 'gallery' ? 'list' : 'grid'}
          label={layout === 'gallery' ? 'Show as a list' : 'Show as covers'}
          onPress={() => set({ layout: layout === 'gallery' ? 'list' : 'gallery' })}
        />
      </View>
      {about}
      {ordered || children ? (
        <View className="flex-row flex-wrap gap-2 px-4 pt-1">
          {ordered ? (
            <Chip label={SORTS[sort].chip} icon="sort" onPress={() => setSorting(true)} />
          ) : null}
          {children}
        </View>
      ) : null}
      <ChoiceSheet<LibraryView['sort']>
        visible={sorting}
        onClose={() => setSorting(false)}
        title="Sort by"
        options={sorts.map((value) => ({ value, label: SORTS[value].label }))}
        value={sort}
        onChange={(next) => (order ? order.onChange(next) : set({ sort: next }))}
      />
    </View>
  );
}

export function BooksNotLoaded({ onAgain }: { onAgain: () => void }) {
  return (
    <View className="gap-3 px-4 pt-6">
      <Text variant="heading">Couldn’t load your books</Text>
      <Text muted>Check that your server is reachable, then try again.</Text>
      <Button label="Try again" onPress={onAgain} />
    </View>
  );
}

/** What of the list couldn't be loaded, under it. */
export function BooksMissing({ books }: { books: Pick<BookList, 'missing' | 'tryAgain'> }) {
  return books.missing ? (
    <View className="flex-row items-center gap-3 px-4 py-2">
      <Text muted>
        {books.missing === 'books'
          ? 'Some books couldn’t be loaded.'
          : 'The letter strip couldn’t be loaded.'}
      </Text>
      <Button label="Try again" variant="text" onPress={books.tryAgain} />
    </View>
  ) : null;
}
