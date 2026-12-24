import { sharedLine, volumeLabel, type BookSummary } from '@carrel/client';
import { memo } from 'react';
import { Pressable, View } from 'react-native';

import { useListCover } from '@/api/queries';
import { authorLine } from '@/lib/format';

import { useTheme } from '@/theme/ThemeProvider';

import { useBookPress } from './BookSelection';
import { CheckBox } from './CheckBox';
import { Cover } from './Cover';
import { Icon } from './Icon';
import { ProgressBar } from './ProgressBar';
import { Text } from './Text';

/** Without a connection: whether a book opens. */
export const hereLine = (here: boolean | undefined) =>
  here === undefined ? null : here ? 'On this phone' : 'Needs a connection';

/** A cover with its title and author under it: the Library's shelves and the All books gallery. */
export const BookTile = memo(function BookTile({
  book,
  width,
  showProgress,
  volume = false,
  selectable = false,
}: {
  book: BookSummary;
  width: number;
  showProgress?: boolean;
  /** Says which volume of its series it is. */
  volume?: boolean;
  selectable?: boolean;
}) {
  const cover = useListCover(book);
  const { active, checked, not, here, props } = useBookPress(book, selectable);
  const by = [volume && volumeLabel(book), authorLine(book.authors)].filter(Boolean).join(' · ');
  const pale = here === false || !!not;
  return (
    <Pressable
      {...props}
      accessibilityLabel={[book.title, by, sharedLine(book), not ?? hereLine(here)]
        .filter(Boolean)
        .join(', ')}
      style={{ width }}
      className="gap-2"
    >
      <View style={{ opacity: pale ? 0.45 : 1 }}>
        <Cover
          title={book.title}
          color={book.coverColor}
          ink={book.coverInk}
          {...cover}
          aspect={book.coverAspect}
          width={width}
          variant="shelf"
        />
      </View>
      {here && !active ? (
        <View pointerEvents="none" className="absolute right-1 top-1 z-10">
          <PhoneSign />
        </View>
      ) : null}
      {active && (
        <View pointerEvents="none" className="absolute right-1 top-1 z-10 rounded-md bg-surface">
          <CheckBox on={checked} />
        </View>
      )}
      {showProgress ? <ProgressBar value={book.progress?.fraction ?? 0} className="mt-1" /> : null}
      <View>
        <Text
          variant="caption"
          muted={pale}
          style={{ fontSize: 15, lineHeight: 20 }}
          numberOfLines={2}
        >
          {book.title}
        </Text>
        <View className="flex-row items-center gap-1.5">
          <Text
            variant="caption"
            muted={!not}
            numberOfLines={1}
            className="shrink"
            style={{ fontSize: 13, lineHeight: 18, ...(not ? { fontWeight: '500' } : {}) }}
          >
            {/* (In place of who wrote it: every tile in a gallery is as tall.) */}
            {not ?? by}
          </Text>
          {/* One's own only have the sign, since they can be many. */}
          {book.shared && !book.sharedBy ? <SharedSign /> : null}
        </View>
        {book.sharedBy ? (
          <View className="flex-row items-center gap-1">
            <SharedSign />
            <Text
              variant="caption"
              muted
              numberOfLines={1}
              className="shrink"
              style={{ fontSize: 13, lineHeight: 18 }}
            >
              {book.sharedBy.name}
            </Text>
          </View>
        ) : null}
      </View>
    </Pressable>
  );
});

/** Without a connection, on the books that open all the same. */
export function PhoneSign() {
  const { colors } = useTheme();
  return (
    <View className="rounded-full bg-surface p-1">
      <Icon name="phone" size={16} color={colors.text} />
    </View>
  );
}

function SharedSign() {
  const { colors } = useTheme();
  return <Icon name="people" size={13} color={colors['text-muted']} />;
}

/**
 * The most room a tile takes (a two-line title, and who shared it where others' books are), so a gallery can work
 * out where each row is.
 */
export const tileHeight = (width: number, fontScale: number, others: boolean) =>
  Math.round(width * 1.5) + 8 + Math.ceil((others ? 76 : 58) * fontScale);
