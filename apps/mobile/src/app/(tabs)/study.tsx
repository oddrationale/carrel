import { hasRetention, type DeckSummary, type StudyStats } from '@carrel/client';
import { useQueryClient } from '@tanstack/react-query';
import { router } from 'expo-router';
import { useMemo, useState } from 'react';
import { ActivityIndicator, Pressable, View } from 'react-native';

import {
  useBooks,
  useCoverSource,
  useDecks,
  useQueryKey,
  useStudyStats,
  useStudySummary,
} from '@/api/queries';
import { Button } from '@/components/Button';
import { Cover } from '@/components/Cover';
import { Icon } from '@/components/Icon';
import { GroupLabel, Tag } from '@/components/ListRow';
import { LargeTitleScreen } from '@/components/Screen';
import { Text } from '@/components/Text';
import { LibrarianButton, useLibrarian } from '@/librarian/entry';
import { nextDueCaption, plural } from '@/lib/format';
import { useTheme } from '@/theme/ThemeProvider';

function deckCaption(d: DeckSummary) {
  const parts = [plural(d.total, 'card')];
  const next = d.due > 0 ? null : nextDueCaption(d.nextDue);
  if (next) parts.push(next);
  return parts.join(' · ');
}

function DeckRow({
  deck,
  cover,
}: {
  deck: DeckSummary;
  cover?: { color: string; ink?: string; url?: string; aspect?: number };
}) {
  const { colors } = useTheme();
  const src = useCoverSource();
  const title = deck.bookTitle ?? deck.title.replace(/ flashcards$/, '');
  return (
    <Pressable
      accessibilityRole="button"
      onPress={() => router.push({ pathname: '/deck/[id]', params: { id: deck.id } })}
      android_ripple={{ color: colors['surface-2'] }}
      className="min-h-18 flex-row items-center gap-4 px-4 py-2"
    >
      <Cover
        title={title}
        color={cover?.color}
        ink={cover?.ink}
        source={src(cover?.url ? `${cover.url}&size=sm` : null)}
        aspect={cover?.aspect}
        width={40}
        fit="center"
        variant="thumb"
      />
      <View className="min-w-0 flex-1">
        <Text variant="body-strong" numberOfLines={2}>
          {title}
        </Text>
        <Text variant="caption" muted numberOfLines={1}>
          {deckCaption(deck)}
        </Text>
      </View>
      {deck.due > 0 ? <Tag kind="accent" label={`${deck.due} due`} /> : null}
      <Icon name="chevronRight" size={20} color={colors['text-muted']} />
    </Pressable>
  );
}

function Stat({ value, label }: { value: string; label: string }) {
  return (
    <View className="flex-1 gap-0.5">
      <Text variant="title" style={{ fontVariant: ['tabular-nums'] }}>
        {value}
      </Text>
      <Text variant="caption" muted>
        {label}
      </Text>
    </View>
  );
}

const DAY = 86400000;
function isoDay(d: Date) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** Calm stats: reviews, retention, a 12-week study-days calendar and the 14-day forecast. No streaks. */
function StatsBlock({ stats }: { stats: StudyStats }) {
  const { colors } = useTheme();
  const weeks = 12;
  const days = useMemo(
    () => new Set(stats.studyDays.map((d) => d.slice(0, 10))),
    [stats.studyDays],
  );
  // Columns are weeks (oldest first), rows Monday..Sunday.
  const today = new Date();
  const dow = (today.getDay() + 6) % 7;
  const start = new Date(
    today.getFullYear(),
    today.getMonth(),
    today.getDate() - dow - (weeks - 1) * 7,
  );
  const cols = Array.from({ length: weeks }, (_, w) =>
    Array.from({ length: 7 }, (_, r) => {
      const d = new Date(start.getTime() + (w * 7 + r) * DAY);
      return { key: isoDay(d), future: d.getTime() > today.getTime(), on: days.has(isoDay(d)) };
    }),
  );
  const inWindow = cols.flat().filter((c) => c.on).length;
  const max = Math.max(1, ...stats.forecast.map((f) => f.count));
  const forecastTotal = stats.forecast.reduce((n, f) => n + f.count, 0);
  return (
    <View className="gap-6 px-4">
      <View className="flex-row gap-4">
        <Stat value={String(stats.reviewsToday)} label="Reviews today" />
        <Stat value={String(stats.reviews30d)} label="Last 30 days" />
        <Stat
          value={hasRetention(stats) ? `${Math.round(stats.retention30d * 100)}%` : '–'}
          label="Remembered"
        />
      </View>

      <View className="gap-2">
        <Text variant="body-strong">Study days</Text>
        <View
          className="flex-row gap-1"
          accessible
          accessibilityLabel={`You studied on ${plural(inWindow, 'day')} in the last ${weeks} weeks.`}
        >
          {cols.map((col, i) => (
            <View key={i} className="flex-1 gap-1">
              {col.map((c) => (
                <View
                  key={c.key}
                  style={{
                    aspectRatio: 1,
                    borderRadius: 3,
                    backgroundColor: c.on
                      ? colors.progress
                      : c.future
                        ? 'transparent'
                        : colors['surface-2'],
                  }}
                />
              ))}
            </View>
          ))}
        </View>
        <Text variant="caption" muted>
          {`${plural(inWindow, 'day')} in the last ${weeks} weeks`}
        </Text>
      </View>

      <View className="gap-2">
        <Text variant="body-strong">Next 14 days</Text>
        <View
          className="h-20 flex-row items-end gap-1"
          accessible
          accessibilityLabel={`${plural(forecastTotal, 'card')} due in the next 14 days.`}
        >
          {stats.forecast.map((f) => (
            <View key={f.date} className="flex-1 justify-end" style={{ height: '100%' }}>
              <View
                style={{
                  height: f.count ? Math.max(4, (f.count / max) * 72) : 2,
                  borderRadius: 2,
                  backgroundColor: f.count ? colors.progress : colors.track,
                }}
              />
            </View>
          ))}
        </View>
        <View className="flex-row justify-between">
          <Text variant="caption" muted>
            Today
          </Text>
          <Text variant="caption" muted>
            {forecastTotal ? `${plural(forecastTotal, 'card')} due` : 'Nothing due'}
          </Text>
          <Text variant="caption" muted>
            {stats.forecast.length
              ? new Date(
                  `${stats.forecast[stats.forecast.length - 1]!.date}T12:00:00`,
                ).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
              : ''}
          </Text>
        </View>
      </View>
    </View>
  );
}

export default function StudyScreen() {
  const summary = useStudySummary();
  const librarian = useLibrarian();
  const decks = useDecks();
  const stats = useStudyStats();
  const books = useBooks({ sort: 'title', limit: 500 });
  const qc = useQueryClient();
  const key = useQueryKey();
  const [refreshing, setRefreshing] = useState(false);
  const s = summary.data;
  const items = decks.data?.items ?? [];
  const totalCards = items.reduce((n, d) => n + d.total, 0);
  const coverOf = (bookId: string) => {
    const b = books.data?.items.find((x) => x.id === bookId);
    return b
      ? { color: b.coverColor, ink: b.coverInk, url: b.coverUrl, aspect: b.coverAspect }
      : undefined;
  };

  return (
    <LargeTitleScreen
      title="Study"
      actions={librarian.on ? <LibrarianButton name={librarian.name} /> : undefined}
      refreshing={refreshing}
      onRefresh={async () => {
        setRefreshing(true);
        await Promise.all(
          ['study-summary', 'decks', 'study-stats'].map((k) =>
            qc.invalidateQueries({ queryKey: [key, k] }),
          ),
        ).finally(() => setRefreshing(false));
      }}
    >
      <View className="px-4">
        {!s ? (
          summary.isError ? (
            <View className="gap-3 rounded-lg bg-surface-2 p-5">
              <Text variant="heading">Couldn’t load your cards</Text>
              <Button label="Try again" onPress={() => summary.refetch()} />
            </View>
          ) : (
            <ActivityIndicator className="py-8" />
          )
        ) : s.due > 0 ? (
          <View className="gap-1 rounded-lg bg-tonal p-5">
            <Text variant="title">{`${plural(s.due, 'card')} due`}</Text>
            <Text variant="caption" muted>
              {`About ${plural(Math.max(1, s.minutes), 'minute')}${
                s.fromBooks.length === 1
                  ? ` · all from ${s.fromBooks[0]}`
                  : s.fromBooks.length > 1
                    ? ` · from ${plural(s.fromBooks.length, 'book')}`
                    : ''
              }`}
            </Text>
            <View className="pt-3">
              <Button
                label="Start review"
                variant="primary"
                block
                onPress={() => router.push('/review')}
              />
            </View>
          </View>
        ) : (
          <View className="gap-1 rounded-lg bg-tonal p-5">
            <Text variant="title">Caught up for now</Text>
            <Text variant="caption" muted>
              {s.soon
                ? `${plural(s.soon.count, `${s.soon.bookTitle} card`)} come${s.soon.count === 1 ? 's' : ''} back in ${s.soon.inLabel}.`
                : totalCards
                  ? 'No cards are due. Keep reading; they come back when it’s time.'
                  : 'No cards yet. Make cards from what you read.'}
            </Text>
          </View>
        )}
      </View>

      {items.length ? (
        <>
          <GroupLabel>{`Your decks · ${plural(totalCards, 'card')}`}</GroupLabel>
          {items.map((d) => (
            <DeckRow key={d.id} deck={d} cover={coverOf(d.bookId)} />
          ))}
        </>
      ) : decks.isSuccess ? (
        <View className="gap-1 px-4 pt-6">
          <Text variant="heading">No decks yet</Text>
          <Text muted>
            Each book gets its own deck when you make its first card. Open a book and tap
            Flashcards.
          </Text>
        </View>
      ) : null}

      {stats.data ? (
        <>
          <GroupLabel>Your study</GroupLabel>
          <StatsBlock stats={stats.data} />
        </>
      ) : null}
    </LargeTitleScreen>
  );
}
