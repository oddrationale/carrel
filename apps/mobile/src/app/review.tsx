import { createReview, GRADES, messageOf, reviewWords, undeleteCard } from '@carrel/client';
import { uuid } from 'expo';
import { router, useLocalSearchParams } from 'expo-router';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { ActivityIndicator, Pressable, ScrollView, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useInvalidateStudy } from '@/api/queries';
import { Button, IconButton } from '@/components/Button';
import { CardEditor } from '@/components/CardEditor';
import { Icon } from '@/components/Icon';
import { ProgressBar } from '@/components/ProgressBar';
import { Text } from '@/components/Text';
import { openReader } from '@/lib/navigation';
import { unsureAnswer } from '@/lib/unsureAnswer';
import { useSession } from '@/session/SessionProvider';
import { useTheme } from '@/theme/ThemeProvider';
import { useSnackbar } from '@/ui/Snackbar';

function Overline({ children, primary }: { children: string; primary?: boolean }) {
  return (
    <Text
      variant="label"
      tone={primary ? 'primary' : 'muted'}
      style={{ letterSpacing: 1, fontWeight: '500' }}
    >
      {children}
    </Text>
  );
}

export default function ReviewScreen() {
  const { deckId } = useLocalSearchParams<{ deckId?: string }>();
  const insets = useSafeAreaInsets();
  const { colors } = useTheme();
  const { client, phone, session } = useSession();
  const snack = useSnackbar();
  const invalidate = useInvalidateStudy();
  const [editing, setEditing] = useState(false);
  // From the cards on this phone, with and without a connection. Until it has them, the server is asked.
  const [round] = useState(() => phone.study.begin());
  const options = {
    client: phone.study.over(client),
    clock: phone.clock,
    newId: () => uuid.v4(),
    userId: session?.user.id ?? '',
    store: unsureAnswer,
    deckId,
    say: snack.show,
    onLeft: () => {
      round.end();
      void invalidate();
    },
  };
  const using = useRef(options);
  useEffect(() => void Object.assign(using.current, options));
  const [review] = useState(() => createReview(using.current));
  const now = useSyncExternalStore(review.subscribe, () => review.now);
  const { phase, item, revealed, busy, reviewed, book } = now;
  const words = reviewWords(now);
  useEffect(() => {
    void round.ready.then(review.load);
    return review.leave;
  }, [review, round]);

  return (
    <View className="flex-1 bg-bg" style={{ paddingTop: insets.top, paddingBottom: insets.bottom }}>
      <View className="h-16 flex-row items-center gap-1 px-1">
        <IconButton icon="close" label="Close review" onPress={() => router.back()} />
        <Text
          variant="bar-title"
          className="ml-3 flex-1"
          numberOfLines={1}
          accessibilityRole="header"
        >
          {words.title}
        </Text>
        {reviewed > 0 ? <IconButton icon="undo" label="Undo" onPress={review.undo} /> : null}
        {phase === 'card' && item ? (
          <IconButton icon="pencil" label="Edit card" onPress={() => setEditing(true)} />
        ) : null}
      </View>
      {phase === 'card' ? <ProgressBar value={words.progress} className="mx-4" /> : null}

      {phase === 'loading' ? <ActivityIndicator className="pt-16" /> : null}
      {phase === 'error' ? (
        <View className="gap-3 px-6 pt-10">
          <Text variant="heading">Can’t load your cards</Text>
          <Text muted>{now.problem}</Text>
          <Button label="Try again" onPress={review.retry} />
        </View>
      ) : null}

      {phase === 'card' && item ? (
        <>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={revealed ? 'Card, answer shown' : 'Card. Tap to show the answer'}
            onPress={review.reveal}
            className="mx-4 mb-3 mt-4 flex-1 rounded-lg bg-surface"
            style={{
              borderWidth: 1,
              borderColor: colors.border,
              boxShadow: '0 1px 2px rgba(0,0,0,0.06)',
            }}
          >
            <ScrollView contentContainerClassName="gap-2 p-6">
              <Overline>QUESTION</Overline>
              <Text variant="heading">{item.card.question}</Text>
              {revealed ? (
                <>
                  <View className="my-3 border-t border-border" />
                  <Overline primary>ANSWER</Overline>
                  <Text>{item.card.answer}</Text>
                </>
              ) : null}
            </ScrollView>
            <View className="flex-row items-center gap-1.5 px-6 pb-5">
              <Icon name="openBook" size={16} color={colors['text-muted']} />
              <Text variant="caption" muted numberOfLines={1} className="flex-1">
                {[item.bookTitle, item.card.source?.label].filter(Boolean).join(' · ')}
              </Text>
            </View>
          </Pressable>
          <View className="px-4 pb-4">
            {revealed ? (
              <View className="flex-row gap-2">
                {GRADES.map((g) => (
                  <Pressable
                    key={g.rating}
                    accessibilityRole="button"
                    accessibilityLabel={`${g.label}, ${item.intervals[g.rating]}`}
                    disabled={busy}
                    onPress={() => void review.grade(g.rating)}
                    android_ripple={{ color: colors['surface-2'] }}
                    className="h-[60px] flex-1 items-center justify-center overflow-hidden rounded-md"
                    style={{ borderWidth: 1, borderColor: colors.outline, opacity: busy ? 0.6 : 1 }}
                  >
                    <Text variant="body-strong" style={{ fontSize: 15 }}>
                      {g.label}
                    </Text>
                    <Text variant="caption" muted style={{ fontSize: 13, lineHeight: 18 }}>
                      {item.intervals[g.rating]}
                    </Text>
                  </Pressable>
                ))}
              </View>
            ) : (
              <Pressable
                accessibilityRole="button"
                onPress={review.reveal}
                android_ripple={{ color: 'rgba(255,255,255,0.18)' }}
                className="h-[60px] items-center justify-center overflow-hidden rounded-md bg-primary-fill"
              >
                <Text variant="body-strong" tone="on-primary-fill">
                  Show answer
                </Text>
              </Pressable>
            )}
          </View>
        </>
      ) : null}

      {phase === 'done' ? (
        <View className="flex-1 items-center justify-center gap-2 px-6">
          <View className="mb-4 h-[72px] w-[72px] items-center justify-center rounded-full bg-tonal">
            <Icon name="check" size={32} color={colors.primary} />
          </View>
          <Text variant="title" className="text-center">
            {words.done}
          </Text>
          {words.remembered ? (
            <Text muted className="text-center">
              {words.remembered}
            </Text>
          ) : null}
          {words.again ? (
            <Text variant="caption" muted className="pt-1 text-center">
              {words.again}
            </Text>
          ) : null}
          <View className="w-full gap-2 pt-6">
            <Button label="Done" variant="primary" block onPress={() => router.back()} />
            {book?.title ? (
              <View className="items-center">
                <Button
                  variant="text"
                  lines={2}
                  label={`Keep reading ${book.title}`}
                  onPress={async () => {
                    try {
                      const here = phone.downloads.book(book.id);
                      const b = here ? phone.withPlaces(here) : await client.book(book.id);
                      router.back();
                      if (!openReader(b))
                        router.push({ pathname: '/book/[id]', params: { id: b.id } });
                    } catch {
                      router.back();
                    }
                  }}
                />
              </View>
            ) : null}
          </View>
        </View>
      ) : null}

      {item ? (
        <CardEditor
          visible={editing}
          card={item.card}
          bookId={item.card.bookId}
          onClose={() => setEditing(false)}
          onSaved={(card) => {
            setEditing(false);
            phone.study.edited(card.id, card);
            review.edited(card);
            snack.show(card.suspended ? 'Card suspended.' : 'Card saved.');
          }}
          onDelete={async (card) => {
            setEditing(false);
            try {
              await client.deleteCard(card.id);
              phone.study.edited(card.id, null);
              review.edited(null);
              snack.show('Card deleted.', {
                action: 'Undo',
                onAction: async () => {
                  try {
                    await undeleteCard(client, card);
                    phone.study.edited(card.id, undefined);
                    review.edited(null);
                  } catch (e) {
                    snack.show(messageOf(e));
                  }
                },
              });
            } catch {
              snack.show('Can’t delete the card.');
            }
          }}
        />
      ) : null}
    </View>
  );
}
