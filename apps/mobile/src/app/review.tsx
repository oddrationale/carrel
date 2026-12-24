import { createCardAnswers, type Rating, type ReviewDone, type ReviewItem } from '@carrel/client';
import { uuid } from 'expo';
import { router, useLocalSearchParams } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useInvalidateStudy } from '@/api/queries';
import { Button, IconButton } from '@/components/Button';
import { CardEditor } from '@/components/CardEditor';
import { Icon } from '@/components/Icon';
import { ProgressBar } from '@/components/ProgressBar';
import { Text } from '@/components/Text';
import { plural } from '@/lib/format';
import { openReader } from '@/lib/navigation';
import { unsureAnswer } from '@/lib/unsureAnswer';
import { useSession } from '@/session/SessionProvider';
import { useTheme } from '@/theme/ThemeProvider';
import { useSnackbar } from '@/ui/Snackbar';

const GRADES: { rating: Rating; label: string }[] = [
  { rating: 'again', label: 'Again' },
  { rating: 'hard', label: 'Hard' },
  { rating: 'good', label: 'Good' },
  { rating: 'easy', label: 'Easy' },
];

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
  const [item, setItem] = useState<ReviewItem | null>(null);
  const [remaining, setRemaining] = useState(0);
  const [done, setDone] = useState<ReviewDone | null>(null);
  const [reviewed, setReviewed] = useState(0);
  const [revealed, setRevealed] = useState(false);
  const [phase, setPhase] = useState<'loading' | 'card' | 'done' | 'error'>('loading');
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState(false);
  const [lastBook, setLastBook] = useState<{ id: string; title?: string } | null>(null);
  const shownAt = useRef(Date.now());
  const userId = session?.user.id ?? '';
  const using = useRef({
    client,
    clock: phone.clock,
    newId: () => uuid.v4(),
    userId,
    store: unsureAnswer,
  });
  useEffect(() => {
    Object.assign(using.current, { client, clock: phone.clock, userId });
  }, [client, phone, userId]);
  const [answers] = useState(() => createCardAnswers(using.current));

  const load = useCallback(async () => {
    try {
      const r = await answers.next(deckId);
      setRemaining(r.remaining);
      setDone(r.done);
      setRevealed(false);
      if (r.item) {
        setItem(r.item);
        setLastBook({ id: r.item.card.bookId, title: r.item.bookTitle });
        shownAt.current = Date.now();
        setPhase('card');
      } else {
        setItem(null);
        setPhase('done');
      }
    } catch {
      setPhase('error');
    }
  }, [answers, deckId]);

  useEffect(() => {
    void load();
    return () => {
      void invalidate();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const grade = async (rating: Rating) => {
    if (!item || busy) return;
    setBusy(true);
    try {
      const r = await answers.answer(
        item.card.id,
        rating,
        Math.min(Date.now() - shownAt.current, 3_600_000),
        deckId,
      );
      setReviewed((n) => n + 1);
      setRevealed(false);
      setRemaining(r.remaining);
      if (r.next) {
        setItem(r.next);
        setLastBook({ id: r.next.card.bookId, title: r.next.bookTitle });
        shownAt.current = Date.now();
      } else {
        await load();
      }
    } catch (e) {
      snack.show(e instanceof Error ? e.message : 'Couldn’t save that grade. Try again.');
    } finally {
      setBusy(false);
    }
  };

  const undo = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const card = await answers.undo();
      if (card) setReviewed((n) => Math.max(0, n - 1));
      else snack.show('Nothing to undo.');
      await load();
    } catch (e) {
      snack.show(e instanceof Error ? e.message : 'Couldn’t undo that. Try again.');
    } finally {
      setBusy(false);
    }
  };

  const retry = () => {
    setPhase('loading');
    void load();
  };

  const total = reviewed + remaining;
  const title = phase === 'card' && total > 0 ? `Review · ${reviewed + 1} of ${total}` : 'Review';
  const again = done?.again ?? 0;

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
          {title}
        </Text>
        {reviewed > 0 ? <IconButton icon="undo" label="Undo last grade" onPress={undo} /> : null}
        {phase === 'card' && item ? (
          <IconButton icon="pencil" label="Edit card" onPress={() => setEditing(true)} />
        ) : null}
      </View>
      {phase === 'card' ? (
        <ProgressBar value={total ? reviewed / total : 0} className="mx-4" />
      ) : null}

      {phase === 'loading' ? <ActivityIndicator className="pt-16" /> : null}
      {phase === 'error' ? (
        <View className="gap-3 px-6 pt-10">
          <Text variant="heading">Couldn’t load your cards</Text>
          <Text muted>Check that your server is reachable.</Text>
          <Button label="Try again" onPress={retry} />
        </View>
      ) : null}

      {phase === 'card' && item ? (
        <>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={revealed ? 'Card, answer shown' : 'Card. Tap to show the answer'}
            onPress={() => setRevealed(true)}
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
                    onPress={() => void grade(g.rating)}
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
                onPress={() => setRevealed(true)}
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
            {reviewed > 0 || (done?.total ?? 0) > 0 ? 'Review complete' : 'All done for today'}
          </Text>
          {done && done.total > 0 ? (
            <Text
              muted
              className="text-center"
            >{`You remembered ${done.firstTry} of ${done.total} on the first try.`}</Text>
          ) : (
            <Text muted className="text-center">
              No cards are due right now.
            </Text>
          )}
          {again > 0 ? (
            <Text variant="caption" muted className="pt-1 text-center">
              {`${plural(again, 'card')} to try again in 10 minutes.`}
            </Text>
          ) : null}
          <View className="w-full gap-2 pt-6">
            <Button label="Done" variant="primary" block onPress={() => router.back()} />
            {lastBook?.title ? (
              <View className="items-center">
                <Button
                  variant="text"
                  lines={2}
                  label={`Keep reading ${lastBook.title}`}
                  onPress={async () => {
                    try {
                      const b = await client.book(lastBook.id);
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
            if (card.suspended) {
              snack.show('Card suspended.');
              void load();
            } else {
              setItem({ ...item, card });
              snack.show('Card saved.');
            }
          }}
          onDelete={async (card) => {
            setEditing(false);
            try {
              await client.deleteCard(card.id);
              await load();
              snack.show('Card deleted.', {
                action: 'Undo',
                onAction: async () => {
                  // The server has no undelete: put the same card back (it starts as new).
                  const c = await client.createCard({
                    bookId: card.bookId,
                    question: card.question,
                    answer: card.answer,
                    source: card.source,
                  } as never);
                  if (card.suspended) await client.updateCard(c.id, { suspended: true });
                  await load();
                },
              });
            } catch {
              snack.show('Couldn’t delete the card.');
            }
          }}
        />
      ) : null}
    </View>
  );
}
