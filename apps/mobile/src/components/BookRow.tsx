import { sharedLine, volumeLabel, type BookSummary } from '@carrel/client';
import { memo } from 'react';
import { Pressable, View } from 'react-native';

import { useListCover } from '@/api/queries';
import { authorLine } from '@/lib/format';
import { useTheme } from '@/theme/ThemeProvider';

import { useBookPress } from './BookSelection';
import { hereLine, PhoneSign } from './BookTile';
import { CheckBox } from './CheckBox';
import { Cover } from './Cover';
import { Text } from './Text';

/** Book list row: 40dp typographic thumb, title, author, and a line of what else there is to say. */
export const BookRow = memo(function BookRow({
  book,
  caption,
  facts,
  volume = false,
  onPress,
  selectable = false,
}: {
  book: BookSummary;
  caption?: string;
  /** What it has and who sees it, in one short line. */
  facts?: string;
  /** Says which volume of its series it is. */
  volume?: boolean;
  onPress?: () => void;
  selectable?: boolean;
}) {
  const cover = useListCover(book);
  const { colors } = useTheme();
  const { active, checked, here, props } = useBookPress(book, selectable, onPress);
  const line =
    caption ??
    // (The facts say who shares it.)
    [volume && volumeLabel(book), authorLine(book.authors), facts ? undefined : sharedLine(book)]
      .filter(Boolean)
      .join(' · ');
  return (
    <Pressable
      {...props}
      accessibilityLabel={[book.title, line, facts, caption === undefined && hereLine(here)]
        .filter(Boolean)
        .join(', ')}
      android_ripple={{ color: colors['surface-2'] }}
      className="min-h-18 flex-row items-center gap-4 px-4 py-2"
    >
      {active && <CheckBox on={checked} />}
      <View style={{ opacity: here === false ? 0.45 : 1 }}>
        <Cover
          title={book.title}
          color={book.coverColor}
          ink={book.coverInk}
          {...cover}
          aspect={book.coverAspect}
          width={40}
          fit="center"
          variant="thumb"
        />
      </View>
      <View className="min-w-0 flex-1">
        <Text variant="body-strong" muted={here === false} numberOfLines={facts ? 1 : 2}>
          {book.title}
        </Text>
        <Text variant="caption" muted numberOfLines={1}>
          {line}
        </Text>
        {facts ? (
          <Text variant="caption" muted numberOfLines={1}>
            {facts}
          </Text>
        ) : null}
      </View>
      {/* (With a line of its own it is about something else.) */}
      {here && !active && caption === undefined ? <PhoneSign /> : null}
    </Pressable>
  );
});
