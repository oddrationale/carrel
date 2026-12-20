import type { Card } from '@carrel/client';
import { useQueryClient } from '@tanstack/react-query';
import { router, useLocalSearchParams } from 'expo-router';
import { useMemo, useState } from 'react';
import { ActivityIndicator, Pressable, RefreshControl, ScrollView, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { usePlayerState } from '@/audio';
import { useNowPlaying } from '@/audio/nowPlaying';
import { useDeck, useInvalidateStudy, useQueryKey } from '@/api/queries';
import { Button, IconButton } from '@/components/Button';
import { CardEditor } from '@/components/CardEditor';
import { Icon } from '@/components/Icon';
import { GroupLabel } from '@/components/ListRow';
import { MINI_PLAYER_SPACE, MiniPlayer } from '@/components/MiniPlayer';
import { TopBar } from '@/components/Screen';
import { Text } from '@/components/Text';
import { plural, relativeDue } from '@/lib/format';
import { useSession } from '@/session/SessionProvider';
import { useTheme } from '@/theme/ThemeProvider';
import { useSnackbar, useSnackbarInset } from '@/ui/Snackbar';

type Filter = 'all' | 'due' | 'suspended';

function Segmented({
  value,
  onChange,
  items,
}: {
  value: Filter;
  onChange: (f: Filter) => void;
  items: { value: Filter; label: string; count: number }[];
}) {
  const { colors } = useTheme();
  return (
    <View className="mx-4 flex-row rounded-full bg-surface-2 p-1" accessibilityRole="tablist">
      {items.map((it) => {
        const on = it.value === value;
        return (
          <Pressable
            key={it.value}
            accessibilityRole="tab"
            accessibilityState={{ selected: on }}
            onPress={() => onChange(it.value)}
            className="h-10 flex-1 flex-row items-center justify-center gap-1.5 rounded-full"
            style={
              on
                ? { backgroundColor: colors.surface, boxShadow: '0 1px 3px rgba(0,0,0,0.14)' }
                : undefined
            }
          >
            <Text
              variant="caption"
              style={{ fontWeight: on ? '600' : '500' }}
              tone={on ? 'default' : 'muted'}
            >
              {it.label}
            </Text>
            {it.count > 0 ? (
              <Text variant="caption" muted>
                {String(it.count)}
              </Text>
            ) : null}
          </Pressable>
        );
      })}
    </View>
  );
}

function CardRow({
  card,
  caption,
  onPress,
}: {
  card: Card;
  caption?: string;
  onPress: () => void;
}) {
  const { colors } = useTheme();
  return (
    <Pressable
      accessibilityRole="button"
      onPress={onPress}
      android_ripple={{ color: colors['surface-2'] }}
      className="min-h-14 flex-row items-center gap-3 px-4 py-3"
    >
      <View className="min-w-0 flex-1">
        <Text numberOfLines={3}>{card.question}</Text>
        {caption ? (
          <Text variant="caption" muted>
            {caption}
          </Text>
        ) : null}
      </View>
      <Icon name="chevronRight" size={20} color={colors['text-muted']} />
    </Pressable>
  );
}

export default function DeckScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const insets = useSafeAreaInsets();
  const { client } = useSession();
  const snack = useSnackbar();
  const qc = useQueryClient();
  const key = useQueryKey();
  const invalidateStudy = useInvalidateStudy();
  const deck = useDeck(id);
  const np = useNowPlaying();
  const { idle } = usePlayerState();
  const hasMini = !!np.book && !idle;
  useSnackbarInset(hasMini ? MINI_PLAYER_SPACE : 0);
  const [filter, setFilter] = useState<Filter>('all');
  const [editing, setEditing] = useState<Card | null | undefined>(undefined);
  const [hidden, setHidden] = useState<Set<string>>(new Set());
  const [refreshing, setRefreshing] = useState(false);

  const groups = useMemo(() => {
    const now = Date.now();
    const cards = (deck.data?.cards ?? []).filter((c) => !hidden.has(c.id));
    const fresh = cards.filter((c) => !c.suspended && c.state === 'new');
    const dueNow = cards.filter(
      (c) => !c.suspended && c.state !== 'new' && new Date(c.due).getTime() <= now,
    );
    const later = cards
      .filter((c) => !c.suspended && c.state !== 'new' && new Date(c.due).getTime() > now)
      .sort((a, b) => new Date(a.due).getTime() - new Date(b.due).getTime());
    const suspended = cards.filter((c) => c.suspended);
    return { fresh, dueNow, later, suspended, total: cards.length };
  }, [deck.data, hidden]);

  if (!deck.data) {
    return (
      <View className="flex-1 bg-bg">
        <TopBar onBack={() => router.back()} />
        {deck.isError ? (
          <View className="gap-3 px-4 pt-6">
            <Text variant="heading">Couldn’t open this deck</Text>
            <Button label="Try again" onPress={() => deck.refetch()} />
          </View>
        ) : (
          <ActivityIndicator className="pt-10" />
        )}
      </View>
    );
  }
  const d = deck.data.deck;
  const due = Math.max(0, d.due);
  const setData = (fn: (cards: Card[]) => Card[]) =>
    qc.setQueryData([key, 'deck', id], (old: typeof deck.data) =>
      old ? { ...old, cards: fn(old.cards) } : old,
    );

  const deleteCard = (card: Card) => {
    setEditing(undefined);
    setHidden((h) => new Set(h).add(card.id));
    snack.show('Card deleted.', {
      action: 'Undo',
      onAction: () =>
        setHidden((h) => {
          const n = new Set(h);
          n.delete(card.id);
          return n;
        }),
      onDismiss: () => {
        client
          .deleteCard(card.id)
          .then(() => {
            setData((cs) => cs.filter((c) => c.id !== card.id));
            void invalidateStudy();
          })
          .catch(() => snack.show('Couldn’t delete the card.'));
      },
    });
  };

  const onSaved = (card: Card, created: boolean, suspendedChanged: boolean) => {
    const before = editing;
    setEditing(undefined);
    setData((cs) => (created ? [card, ...cs] : cs.map((c) => (c.id === card.id ? card : c))));
    void invalidateStudy();
    if (created) snack.show('Card added to the deck.');
    else if (suspendedChanged && before)
      snack.show(card.suspended ? 'Card suspended.' : 'Card back in reviews.', {
        action: 'Undo',
        onAction: () => {
          void client.updateCard(card.id, { suspended: before.suspended }).then((c) => {
            setData((cs) => cs.map((x) => (x.id === c.id ? c : x)));
            void invalidateStudy();
          });
        },
      });
    else snack.show('Card saved.');
  };

  const show = (f: Filter) => filter === 'all' || filter === f;
  const empty =
    filter === 'suspended'
      ? groups.suspended.length === 0
      : filter === 'due'
        ? groups.fresh.length + groups.dueNow.length === 0
        : groups.total === 0;

  return (
    <View className="flex-1 bg-bg">
      <TopBar
        title={d.title}
        onBack={() => router.back()}
        actions={<IconButton icon="plus" label="New card" onPress={() => setEditing(null)} />}
      />
      <ScrollView
        contentContainerStyle={{
          paddingBottom: insets.bottom + 24 + (hasMini ? MINI_PLAYER_SPACE : 0),
        }}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={async () => {
              setRefreshing(true);
              await deck.refetch().finally(() => setRefreshing(false));
            }}
          />
        }
      >
        <Segmented
          value={filter}
          onChange={setFilter}
          items={[
            { value: 'all', label: 'All', count: groups.total },
            { value: 'due', label: 'Due', count: due },
            { value: 'suspended', label: 'Suspended', count: groups.suspended.length },
          ]}
        />
        {due > 0 && filter !== 'suspended' ? (
          <View className="mx-4 mt-4 flex-row items-center gap-3 rounded-lg bg-tonal py-3 pl-4 pr-3">
            <View className="flex-1">
              <Text variant="body-strong">{`${plural(due, 'card')} due`}</Text>
              <Text variant="caption" muted>
                {`About ${plural(Math.max(1, Math.round(due * 0.5)), 'minute')}`}
              </Text>
            </View>
            <Button
              label="Review"
              variant="primary"
              onPress={() => router.push({ pathname: '/review', params: { deckId: d.id } })}
            />
          </View>
        ) : null}

        {empty ? (
          <View className="gap-1 px-4 pt-8">
            <Text variant="heading">
              {filter === 'suspended'
                ? 'No suspended cards'
                : filter === 'due'
                  ? 'Nothing due'
                  : 'No cards yet'}
            </Text>
            <Text muted>
              {filter === 'suspended'
                ? 'Suspend a card to keep it out of reviews without deleting it.'
                : filter === 'due'
                  ? 'Cards come back here when it’s time to review them.'
                  : 'Tap + to write your first card for this book.'}
            </Text>
          </View>
        ) : null}

        {show('due') && groups.fresh.length ? (
          <>
            <GroupLabel>{`New · ${groups.fresh.length}`}</GroupLabel>
            {groups.fresh.map((c) => (
              <CardRow key={c.id} card={c} onPress={() => setEditing(c)} />
            ))}
          </>
        ) : null}
        {show('due') && groups.dueNow.length ? (
          <>
            <GroupLabel>Due now</GroupLabel>
            {groups.dueNow.map((c) => (
              <CardRow key={c.id} card={c} onPress={() => setEditing(c)} />
            ))}
          </>
        ) : null}
        {filter === 'all' && groups.later.length ? (
          <>
            <GroupLabel>{`Later · ${groups.later.length}`}</GroupLabel>
            {groups.later.map((c) => (
              <CardRow
                key={c.id}
                card={c}
                caption={relativeDue(c.due)}
                onPress={() => setEditing(c)}
              />
            ))}
          </>
        ) : null}
        {show('suspended') && groups.suspended.length ? (
          <>
            <GroupLabel>{`Suspended · ${groups.suspended.length}`}</GroupLabel>
            {groups.suspended.map((c) => (
              <CardRow key={c.id} card={c} onPress={() => setEditing(c)} />
            ))}
          </>
        ) : null}
      </ScrollView>
      <View style={{ position: 'absolute', left: 0, right: 0, bottom: insets.bottom }}>
        <MiniPlayer />
      </View>
      <CardEditor
        visible={editing !== undefined}
        card={editing ?? null}
        bookId={d.bookId}
        onClose={() => setEditing(undefined)}
        onSaved={onSaved}
        onDelete={deleteCard}
      />
    </View>
  );
}
