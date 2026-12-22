import {
  ChatSession,
  chatSuggestions,
  hideOpenLink,
  shortTitle,
  shownSteps,
  type ChatApproval,
  type ChatMessage,
  type ChatStep,
} from '@carrel/client';
import { useQueryClient } from '@tanstack/react-query';
import { router } from 'expo-router';
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ComponentRef,
  type ReactNode,
} from 'react';
import {
  ActivityIndicator,
  AppState,
  Keyboard,
  Pressable,
  ScrollView,
  TextInput,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import type { OpenChat } from '@/app/librarian';
import { playBook } from '@/audio/nowPlaying';
import { useBook, useInvalidateLibrary, useQueryKey } from '@/api/queries';
import { Button } from '@/components/Button';
import { Icon } from '@/components/Icon';
import { Markdown } from '@/components/Markdown';
import { FONT_FAMILY, Text } from '@/components/Text';
import { useSession } from '@/session/SessionProvider';
import { useTheme } from '@/theme/ThemeProvider';
import { useSnackbar, useSnackbarInset } from '@/ui/Snackbar';

import type { Scope } from './ScopeLine';

function useChat(chat: OpenChat, onStarted: (chatId: string) => void) {
  const { client } = useSession();
  const qc = useQueryClient();
  const key = useQueryKey();
  const invalidateLibrary = useInvalidateLibrary();
  const [session] = useState(
    () =>
      new ChatSession(client, chat, (s) => {
        if (s.id) onStarted(s.id);
        void qc.invalidateQueries({ queryKey: [key, 'librarian'] });
        if (s.phase !== 'ready') return;
        // It may have added cards or notes, and it cost something.
        void invalidateLibrary();
        void qc.invalidateQueries({ queryKey: [key, 'settings'] });
      }),
  );
  const state = useSyncExternalStore(session.subscribe, session.getState);
  useEffect(() => {
    void session.open();
    // Android may drop the connection while the app is in the background; the reply went on.
    const sub = AppState.addEventListener('change', (s) => {
      if (s === 'active' && session.getState().phase === 'running') void session.open();
    });
    return () => {
      sub.remove();
      session.close();
    };
  }, [session]);
  return { session, state };
}

const messageOf = (e: unknown) =>
  e instanceof Error ? e.message : 'Something went wrong. Try again.';

export function Conversation({
  chat,
  name,
  header,
  onStarted,
}: {
  chat: OpenChat;
  name: string;
  header: (scope: Scope) => ReactNode;
  onStarted: (chatId: string) => void;
}) {
  const { client } = useSession();
  const { colors } = useTheme();
  const snack = useSnackbar();
  const { session, state } = useChat(chat, onStarted);
  const about = state.book ?? chat.book;
  const detail = useBook(about?.id);
  // The librarian may have just changed the title.
  const book = useMemo(
    () => about && { id: about.id, title: detail.data?.title ?? about.title },
    [about, detail.data?.title],
  );
  useSnackbarInset(72);
  const [protect, setProtect] = useState<boolean>();
  const running = state.phase === 'running';
  const act = (work: Promise<void>) => void work.catch((e: unknown) => snack.show(messageOf(e)));

  const openCite = useCallback(
    async (code: string, quotes: string[]) => {
      try {
        const c = await client.citation(code, quotes);
        Keyboard.dismiss();
        if (c.audioMs !== undefined) {
          await playBook(client, await client.book(c.bookId), {
            editionId: c.editionId,
            startAtMs: c.audioMs,
            autoplay: true,
          });
          router.push('/player');
        } else
          router.push({
            pathname: '/reader/[editionId]',
            params: { editionId: c.editionId, bookId: c.bookId, href: c.href, q: c.phrase },
          });
      } catch (e) {
        snack.show(messageOf(e));
      }
    },
    [client, snack],
  );

  // Keep to the end while it is written, unless the reader scrolled up.
  const box = useRef<ComponentRef<typeof ScrollView>>(null);
  const stick = useRef(true);

  const suggestions = useMemo(() => {
    if (!book) return chatSuggestions({});
    const b = detail.data;
    if (!b) return [];
    const furthest = b.furthest ?? 0;
    return chatSuggestions({
      book: {
        started: furthest > 0,
        finished: furthest >= 0.98,
        hasText: b.editions.some((e) => e.format === 'epub' || e.hasTranscript),
      },
    });
  }, [book, detail.data]);

  const send = async (text: string) => {
    stick.current = true;
    Keyboard.dismiss();
    await session.send(text);
  };
  const subject = book ? shortTitle(book.title) : 'your books';
  const guarded = protect ?? state.spoilerProtection ?? detail.data?.spoilerProtection;

  return (
    <>
      {header({
        ...(book ? { book } : {}),
        ...(guarded !== undefined ? { protect: guarded } : {}),
        onProtect: setProtect,
      })}
      <ScrollView
        ref={box}
        className="flex-1"
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{ flexGrow: 1, padding: 16, paddingBottom: 20 }}
        scrollEventThrottle={32}
        onScroll={(e) => {
          const { contentOffset, contentSize, layoutMeasurement } = e.nativeEvent;
          stick.current = contentSize.height - contentOffset.y - layoutMeasurement.height < 60;
        }}
        onContentSizeChange={() => {
          if (stick.current && state.messages.length) box.current?.scrollToEnd({ animated: false });
        }}
        onLayout={() => {
          if (stick.current && state.messages.length) box.current?.scrollToEnd({ animated: false });
        }}
      >
        {state.phase === 'loading' ? (
          <ActivityIndicator className="pt-10" />
        ) : state.phase === 'failed' ? (
          <View className="gap-3 pt-6">
            <Text variant="heading">This chat couldn’t be loaded</Text>
            <Text muted>
              {state.offline
                ? 'Can’t reach your server. Check the connection.'
                : 'It may have been deleted.'}
            </Text>
            {state.offline ? (
              <Button label="Try again" onPress={() => void session.open()} />
            ) : null}
          </View>
        ) : state.messages.length === 0 ? (
          <View className="flex-1 justify-end gap-6">
            <View className="items-center gap-2 px-4">
              <View className="h-14 w-14 items-center justify-center rounded-full bg-tonal">
                <Icon name="sparkle" size={26} color={colors.primary} />
              </View>
              <Text variant="heading" className="text-center" accessibilityRole="header">
                {`Ask ${name} about ${subject}`}
              </Text>
              <Text muted className="text-center">
                {book && guarded !== false
                  ? 'Answers cite the book and stay within what you’ve read.'
                  : 'Answers cite the book they come from.'}
              </Text>
            </View>
            {suggestions.length ? (
              <View className="overflow-hidden rounded-lg border border-border bg-surface">
                {suggestions.map((s, i) => (
                  <Pressable
                    key={s}
                    accessibilityRole="button"
                    onPress={() => act(send(s))}
                    android_ripple={{ color: colors['surface-2'] }}
                    className={`min-h-14 flex-row items-center gap-3 px-4 py-2 ${i ? 'border-t border-border' : ''}`}
                  >
                    <Text className="flex-1">{s}</Text>
                    <Icon name="chevronRight" size={20} color={colors['text-muted']} />
                  </Pressable>
                ))}
              </View>
            ) : null}
          </View>
        ) : (
          <View className="gap-6">
            {state.messages.map((m, i) =>
              m.role === 'user' ? (
                <View
                  key={m.id}
                  className="self-end bg-surface-2 px-4 py-2.5"
                  style={{ maxWidth: '85%', borderRadius: 20, borderBottomRightRadius: 6 }}
                >
                  <Text selectable>{m.text}</Text>
                </View>
              ) : (
                <Answer
                  key={m.id}
                  m={m}
                  name={name}
                  onCite={(c, q) => void openCite(c, q)}
                  {...(i === state.messages.length - 1 && !running && !state.approval
                    ? { onRetry: () => act(session.retry()) }
                    : {})}
                />
              ),
            )}
            {state.approval ? (
              <Approval
                approval={state.approval}
                onAnswer={(yes) => act(session.answer(state.approval!.actions.map(() => yes)))}
              />
            ) : null}
            {running && state.offline ? (
              <Text variant="caption" muted accessibilityLiveRegion="polite">
                Can’t reach your server. The answer goes on there; this picks it up again.
              </Text>
            ) : null}
          </View>
        )}
      </ScrollView>
      <Composer
        placeholder={`Ask about ${subject}`}
        running={running}
        disabled={state.phase === 'loading' || state.phase === 'failed'}
        onSend={send}
        onStop={() => act(session.stop())}
      />
    </>
  );
}

function Answer({
  m,
  name,
  onCite,
  onRetry,
}: {
  m: ChatMessage;
  name: string;
  onCite: (code: string, quotes: string[]) => void;
  onRetry?: () => void;
}) {
  const { colors } = useTheme();
  const running = m.status === 'running';
  return (
    <View className="gap-2">
      <View className="flex-row items-center gap-1.5">
        <Icon name="sparkle" size={16} strokeWidth={2} color={colors.primary} />
        <Text variant="caption" tone="primary" style={{ fontWeight: '500' }}>
          {name}
        </Text>
      </View>
      <Steps steps={m.steps} running={running} hasText={!!m.text} />
      {m.text ? (
        <Markdown source={running ? hideOpenLink(m.text) : m.text} onCite={onCite} />
      ) : null}
      {m.status === 'failed' || m.status === 'stopped' ? (
        <View className="flex-row flex-wrap items-center gap-2">
          {m.status === 'failed' ? <Icon name="alert" size={18} color={colors.danger} /> : null}
          <Text variant="caption" muted className="min-w-0 flex-1">
            {m.status === 'failed' ? (m.error?.message ?? 'Something went wrong.') : 'Stopped.'}
          </Text>
          {onRetry ? <Button label="Try again" variant="text" size="sm" onPress={onRetry} /> : null}
        </View>
      ) : null}
    </View>
  );
}

/** What it looked up: one line while it works, and a list to open afterwards. */
function Steps({
  steps,
  running,
  hasText,
}: {
  steps: ChatStep[];
  running: boolean;
  hasText: boolean;
}) {
  const { colors } = useTheme();
  const [open, setOpen] = useState(false);
  const list = shownSteps(steps);
  const now = list.at(-1);
  if (running && !hasText)
    return (
      <View className="flex-row items-center gap-2" accessibilityLiveRegion="polite">
        <ActivityIndicator size="small" />
        <Text variant="caption" muted numberOfLines={1} className="min-w-0 flex-1">
          {now?.label ?? 'Thinking'}
        </Text>
      </View>
    );
  if (!now) return null;
  if (list.length === 1)
    return (
      <Text variant="caption" muted numberOfLines={1}>
        {now.label}
      </Text>
    );
  return (
    <View>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        hitSlop={{ top: 12, bottom: 12 }}
        onPress={() => setOpen(!open)}
        className="flex-row items-center gap-1"
      >
        <Text variant="caption" muted numberOfLines={1} className="flex-shrink">
          {open ? 'What it did' : now.label}
        </Text>
        {open ? null : <Text variant="caption" muted>{`and ${list.length - 1} more`}</Text>}
        <View style={{ transform: [{ rotate: open ? '180deg' : '0deg' }] }}>
          <Icon name="chevronDown" size={16} color={colors['text-muted']} />
        </View>
      </Pressable>
      {open ? (
        <View className="gap-1 pt-1">
          {list.map((s) => (
            <View key={s.id} className="flex-row gap-2">
              <View style={{ marginTop: 2 }}>
                <Icon
                  name={s.status === 'failed' ? 'alert' : 'check'}
                  size={16}
                  color={colors['text-muted']}
                />
              </View>
              <Text variant="caption" muted className="flex-1">
                {s.status === 'failed' ? `${s.label} (didn’t work)` : s.label}
              </Text>
            </View>
          ))}
        </View>
      ) : null}
    </View>
  );
}

function Approval({
  approval,
  onAnswer,
}: {
  approval: ChatApproval;
  onAnswer: (yes: boolean) => void;
}) {
  return (
    <View className="gap-4 rounded-lg bg-tonal p-4" accessibilityLiveRegion="polite">
      {approval.actions.map((a, i) => (
        <View key={i} className="gap-2">
          <Text variant="body-strong">{a.title}</Text>
          {a.details.map(([k, v]) => (
            <View key={k} className="flex-row gap-3">
              <Text variant="caption" muted style={{ width: 88 }}>
                {k}
              </Text>
              <Text variant="caption" numberOfLines={3} className="flex-1">
                {v}
              </Text>
            </View>
          ))}
        </View>
      ))}
      <View className="flex-row justify-end gap-2">
        <Button label="Don’t" size="sm" onPress={() => onAnswer(false)} />
        <Button label="Go ahead" size="sm" variant="primary" onPress={() => onAnswer(true)} />
      </View>
    </View>
  );
}

/** Whether the keyboard is up: it covers the gesture bar, so no room is needed for that. */
function useKeyboardUp() {
  const [up, setUp] = useState(false);
  useEffect(() => {
    const subs = [
      Keyboard.addListener('keyboardDidShow', () => setUp(true)),
      Keyboard.addListener('keyboardDidHide', () => setUp(false)),
    ];
    return () => subs.forEach((s) => s.remove());
  }, []);
  return up;
}

function Composer({
  placeholder,
  running,
  disabled,
  onSend,
  onStop,
}: {
  placeholder: string;
  running: boolean;
  disabled: boolean;
  onSend: (text: string) => Promise<void>;
  onStop: () => void;
}) {
  const insets = useSafeAreaInsets();
  const { colors } = useTheme();
  const snack = useSnackbar();
  const keyboard = useKeyboardUp();
  const [text, setText] = useState('');
  const idle = !text.trim() || disabled;
  const submit = async () => {
    const words = text.trim();
    if (idle || running) return;
    setText('');
    try {
      await onSend(words);
    } catch (e) {
      setText((t) => t || words);
      snack.show(messageOf(e));
    }
  };
  return (
    <View
      className="flex-row items-end gap-2 border-t border-border px-3 pt-3"
      style={{ paddingBottom: 12 + (keyboard ? 0 : insets.bottom) }}
    >
      <TextInput
        value={text}
        onChangeText={setText}
        multiline
        maxLength={20_000}
        placeholder={placeholder}
        accessibilityLabel={placeholder}
        placeholderTextColor={colors['text-muted']}
        selectionColor={colors.primary}
        cursorColor={colors.primary}
        style={{
          flex: 1,
          minHeight: 48,
          maxHeight: 144,
          borderRadius: 24,
          backgroundColor: colors['surface-2'],
          paddingHorizontal: 16,
          paddingVertical: 12,
          fontFamily: FONT_FAMILY,
          fontSize: 16,
          lineHeight: 24,
          textAlignVertical: 'center',
          color: colors.text,
        }}
      />
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={running ? 'Stop' : 'Send'}
        accessibilityState={{ disabled: !running && idle }}
        disabled={!running && idle}
        onPress={running ? onStop : () => void submit()}
        className="h-12 w-12 items-center justify-center rounded-full bg-primary-fill"
        style={{ opacity: !running && idle ? 0.45 : 1 }}
      >
        <Icon
          name={running ? 'stop' : 'arrowUp'}
          size={running ? 20 : 22}
          strokeWidth={2}
          color={colors['on-primary-fill']}
        />
      </Pressable>
    </View>
  );
}
