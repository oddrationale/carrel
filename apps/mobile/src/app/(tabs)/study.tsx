import type { DeckSummary } from '@carrel/client';
import { useQueryClient } from '@tanstack/react-query';
import { ActivityIndicator, View } from 'react-native';

import { useDecks, useStudySummary } from '@/api/queries';
import { GroupLabel, ListRow, Tag } from '@/components/ListRow';
import { LargeTitleScreen } from '@/components/Screen';
import { Text } from '@/components/Text';
import { useSession } from '@/session/SessionProvider';

function plural(n: number, one: string, many = `${one}s`) {
  return `${n} ${n === 1 ? one : many}`;
}

/** "next due tomorrow" / "next due Monday" / "next due Dec 28" */
function nextDueLabel(iso?: string): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  const now = new Date();
  const day = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diff = Math.round((day(d) - day(now)) / 86_400_000);
  if (diff <= 0) return 'next due today';
  if (diff === 1) return 'next due tomorrow';
  if (diff < 7) return `next due ${d.toLocaleDateString('en-US', { weekday: 'long' })}`;
  return `next due ${d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}`;
}

function deckCaption(d: DeckSummary) {
  const parts = [plural(d.total, 'card')];
  if (d.due === 0) {
    const n = nextDueLabel(d.nextDue);
    if (n) parts.push(n);
  }
  return parts.join(' · ');
}

export default function StudyScreen() {
  const { session } = useSession();
  const qc = useQueryClient();
  const summary = useStudySummary();
  const decks = useDecks();
  const items = decks.data?.items ?? [];
  const totalCards = items.reduce((n, d) => n + d.total, 0);
  const s = summary.data;

  return (
    <LargeTitleScreen
      title="Study"
      refreshing={summary.isRefetching || decks.isRefetching}
      onRefresh={() => qc.invalidateQueries({ queryKey: [session?.serverUrl] })}
    >
      {summary.isLoading ? (
        <ActivityIndicator className="mt-12" />
      ) : s ? (
        <View className="mx-4 gap-1 rounded-lg bg-tonal p-6" accessibilityRole="summary">
          {s.due > 0 ? (
            <>
              <Text variant="title">{plural(s.due, 'card')} due</Text>
              <Text muted>
                About {plural(Math.max(1, s.minutes), 'minute')}
                {s.fromBooks.length === 1 ? ` · all from ${s.fromBooks[0]}` : s.fromBooks.length > 1 ? ` · from ${plural(s.fromBooks.length, 'book')}` : ''}
              </Text>
            </>
          ) : (
            <>
              <Text variant="title">Caught up for now</Text>
              <Text muted>
                {s.soon ? `${plural(s.soon.count, `${s.soon.bookTitle} card`)} come back in ${s.soon.inLabel}.` : 'No cards are due. Make cards from what you read.'}
              </Text>
            </>
          )}
        </View>
      ) : summary.isError ? (
        <View className="mx-4 gap-1">
          <Text variant="heading">Can’t load Study</Text>
          <Text muted>Pull down to try again.</Text>
        </View>
      ) : null}

      {items.length > 0 ? (
        <View className="mt-4">
          <GroupLabel>{`Your decks · ${plural(totalCards, 'card')}`}</GroupLabel>
          {items.map((d) => (
            <ListRow
              key={d.id}
              tall
              title={d.bookTitle ?? d.title.replace(/ flashcards$/, '')}
              caption={deckCaption(d)}
              trailing={d.due > 0 ? <Tag kind="accent" label={`${d.due} due`} /> : undefined}
            />
          ))}
        </View>
      ) : decks.isSuccess ? (
        <View className="mx-4 mt-8 gap-1">
          <Text variant="heading">No decks yet</Text>
          <Text muted>Each book gets its own deck when you make its first card.</Text>
        </View>
      ) : null}
    </LargeTitleScreen>
  );
}
