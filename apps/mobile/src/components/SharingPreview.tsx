import {
  NOTHING_TO_SHARE,
  seenFileLine,
  seenItemLine,
  staysHidden,
  type SharingBook,
} from '@carrel/client';
import type { ReactElement } from 'react';
import { FlatList, View } from 'react-native';

import { Text } from './Text';

type Row = { key: string; heading: string } | { key: string; book: SharingBook };

/** What others would see of one book: its files, and what of it they won't. Or why it can't be shared. */
export const seenLines = (book: SharingBook): string[] =>
  book.cannot
    ? [NOTHING_TO_SHARE[book.cannot]]
    : [
        ...(book.files ?? []).map((f) => seenFileLine(f, book.title)),
        ...(book.items ?? []).map(seenItemLine),
        ...(book.hidden.length ? [staysHidden(book.hidden, book)] : []),
      ];

function SeenOfBook({ book, named }: { book: SharingBook; named: boolean }) {
  return (
    <View className="px-6 pb-2">
      {named ? <Text>{book.title}</Text> : null}
      {seenLines(book).map((line, i) => (
        <Text key={i} variant="caption" muted>
          {line}
        </Text>
      ))}
    </View>
  );
}

/**
 * The list before sharing: everything others will see, and which books can't be shared, with why. It scrolls together
 * with what is said above it, and only what is in view is drawn: there can be hundreds of books.
 */
export function EveryoneWillSee({ books, above }: { books: SharingBook[]; above: ReactElement }) {
  const seen = books.filter((b) => !b.cannot && !b.already);
  const stuck = books.filter((b) => b.cannot && !b.already);
  const rows: Row[] = [
    ...(seen.length ? [{ key: 'seen', heading: 'What everyone will see' }] : []),
    ...seen.map((book) => ({ key: book.id, book })),
    ...(stuck.length ? [{ key: 'stuck', heading: 'Can’t be shared' }] : []),
    ...stuck.map((book) => ({ key: book.id, book })),
  ];
  return (
    <FlatList
      data={rows}
      keyExtractor={(row) => row.key}
      style={{ flexGrow: 0, flexShrink: 1 }}
      ListHeaderComponent={above}
      renderItem={({ item }) =>
        'heading' in item ? (
          <Text variant="body-strong" accessibilityRole="header" className="px-6 pb-1 pt-4">
            {item.heading}
          </Text>
        ) : (
          // (One book alone is named above already.)
          <SeenOfBook book={item.book} named={books.length > 1 || !!item.book.cannot} />
        )
      }
    />
  );
}
