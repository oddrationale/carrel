/**
 * Ask Carrel: the chat with Carrel's own agent, as in the web app. How it talks to the server is in
 * `@carrel/client/chat`. It is only loaded when it's opened.
 */
import { REPORT_WORDS, type Chat } from '@carrel/client';
import { answerEnds, answerLink, isPerson, useChat } from '@carrel/client/chat';
import { useQuery } from '@tanstack/react-query';
import { uuid } from 'expo';
import { router } from 'expo-router';
import { useEffect, useRef, useState, type ComponentRef, type ReactNode } from 'react';
import {
  AccessibilityInfo,
  ActivityIndicator,
  Alert,
  BackHandler,
  Keyboard,
  KeyboardAvoidingView,
  Pressable,
  ScrollView,
  TextInput,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useAway } from '@/api/library';
import { useQueryKey } from '@/api/queries';
import { playBook } from '@/audio/nowPlaying';
import { answerPage } from '@/lib/answer-page';
import { ago } from '@/lib/format';
import { fetchWithTimeout } from '@/lib/url';
import { askedInVain, type Phone } from '@/offline';
import { LEVEL_HEADERS } from '@/session/appVersion';
import { useSession } from '@/session/SessionProvider';
import { useTheme } from '@/theme/ThemeProvider';
import { useSnackbar } from '@/ui/Snackbar';

import { Button, IconButton } from './Button';
import { Icon } from './Icon';
import { ListRow } from './ListRow';
import { Markdown, OutsideLink, TextLink } from './Markdown';
import { TopBar } from './Screen';
import { FONT_FAMILY, Text } from './Text';

// LangGraph's client makes ids with this, which React Native doesn't have.
globalThis.crypto ??= {
  getRandomValues: (into: Uint8Array) => {
    into.set(
      uuid
        .v4()
        .replaceAll('-', '')
        .match(/../g)!
        .map((byte) => parseInt(byte, 16)),
    );
    return into;
  },
} as Crypto;

/** The chat that each person had open last, until Carrel is closed or they sign out */
const openLast = new WeakMap<Phone, string | null>();

export default function AskCarrel({ about }: { about?: string }) {
  const { phone } = useSession();
  // `n`: another one for each chat that is opened
  const [chat, setChat] = useState({
    id: about ? null : (openLast.get(phone) ?? null),
    text: about ?? '',
    n: 0,
  });
  const [list, setList] = useState(false);
  const keep = (id: string | null) => void openLast.set(phone, id);
  const show = (id: string | null) => {
    keep(id);
    setChat({ id, text: '', n: chat.n + 1 });
    setList(false);
  };
  useEffect(() => {
    if (!list) return;
    const back = BackHandler.addEventListener('hardwareBackPress', () => (setList(false), true));
    return () => back.remove();
  }, [list]);
  return (
    <>
      <TopBar
        title={list ? 'Chats' : 'Ask Carrel'}
        onBack={() => (list ? setList(false) : router.back())}
        actions={
          <>
            {list ? null : (
              <IconButton icon="history" label="Chats" onPress={() => setList(true)} />
            )}
            <IconButton icon="plus" label="New chat" onPress={() => show(null)} />
          </>
        }
      />
      {list ? (
        <Chats
          onShow={show}
          onDeleted={(id) => {
            if (id !== chat.id) return;
            keep(null);
            setChat({ id: null, text: '', n: chat.n + 1 });
          }}
        />
      ) : (
        <OneChat
          key={chat.n}
          id={chat.id}
          text={chat.text}
          onId={(id) => {
            keep(id);
            setChat((c) => ({ ...c, id }));
          }}
        />
      )}
    </>
  );
}

const Waiting = () => <ActivityIndicator className="flex-1" />;

function Chats({
  onShow,
  onDeleted,
}: {
  onShow: (id: string) => void;
  onDeleted: (id: string) => void;
}) {
  const { client } = useSession();
  const key = useQueryKey();
  const snack = useSnackbar();
  const insets = useSafeAreaInsets();
  const chats = useQuery({
    queryKey: [key, 'chats'],
    queryFn: () => client.chats(),
    staleTime: 0,
    gcTime: 0,
  });
  if (chats.isPending) return <Waiting />;
  const items = chats.data?.items ?? [];
  const askDelete = ({ id, title: name }: Chat) =>
    Alert.alert(
      name ? `Permanently delete chat “${name}”?` : 'Permanently delete this chat?',
      undefined,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Delete',
          style: 'destructive',
          onPress: () =>
            void client.deleteChat(id).then(
              () => (onDeleted(id), chats.refetch()),
              (e: Error) => snack.show(e.message),
            ),
        },
      ],
    );
  return (
    <ScrollView contentContainerStyle={{ paddingBottom: insets.bottom + 16 }}>
      {items.length ? null : (
        <Text muted className="px-4 pt-6">
          {chats.error?.message ?? 'No chats.'}
        </Text>
      )}
      {items.map((c) => {
        const title = c.title || 'Chat';
        return (
          <View key={c.id} className="flex-row items-center pr-1">
            <View className="min-w-0 flex-1">
              <ListRow
                title={title}
                caption={c.busy ? 'Answering…' : ago(c.updatedAt)}
                onPress={() => onShow(c.id)}
              />
            </View>
            <IconButton icon="trash" label={`Delete “${title}”`} onPress={() => askDelete(c)} />
          </View>
        );
      })}
    </ScrollView>
  );
}

const inTime = fetchWithTimeout(60_000);

function OneChat({
  id,
  text: start,
  onId,
}: {
  id: string | null;
  text: string;
  onId: (id: string) => void;
}) {
  const { client, session, phone } = useSession();
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const snack = useSnackbar();
  const away = useAway();
  const [text, setText] = useState(start);
  /** The same, at once: a key or a tap can come twice before the page shows that the message has gone. */
  const typed = useRef(start);
  const type = (words: string) => setText((typed.current = words));
  const { messages, isAnswering, doing, problem, question, ...chat } = useChat({
    baseUrl: session!.serverUrl,
    fetch: async (url, init) => {
      const headers = new Headers(init?.headers);
      for (const [name, value] of Object.entries({ ...LEVEL_HEADERS, ...client.authHeaders() }))
        headers.set(name, value);
      try {
        const res = await inTime(url, { ...init, headers, credentials: 'omit' });
        if (phone.catalog.reachable === false) phone.catalog.refreshNow();
        // Signed out from elsewhere: asking anything through the client brings the sign-in screen.
        if (res.status === 401) void client.me().catch(() => {});
        return res;
      } catch (e) {
        if (init?.signal?.aborted) throw e;
        askedInVain();
        throw new TypeError('Failed to fetch');
      }
    },
    id,
    onId,
    stopChat: (id, words) => client.stopChat(id, words).catch((e: Error) => snack.show(e.message)),
    say: snack.show,
    // (A message that didn't arrive waits for Try again: nothing is sent later by itself.)
    whenBack: (back, sent) => {
      if (!sent) return;
      const { catalog } = phone;
      let away = catalog.reachable === false;
      return catalog.subscribe(() => {
        if (away && catalog.reachable) back();
        away = catalog.reachable === false;
      });
    },
  });
  const last = messages.at(-1);
  const ends = answerEnds(messages, isAnswering || !!question);
  const report = () =>
    router.push({ pathname: '/report', params: { about: REPORT_WORDS.aboutAnswer } });

  // The last line stays in sight, unless one has scrolled up to read.
  const box = useRef<ComponentRef<typeof ScrollView>>(null);
  const atEnd = useRef(true);
  const toEnd = () => atEnd.current && box.current?.scrollToEnd({ animated: false });

  /** TalkBack says the answer in one piece, when it's there. */
  const [wrote, setWrote] = useState(isAnswering);
  useEffect(() => {
    if (wrote && !isAnswering && !question && !isPerson(last) && last?.text)
      AccessibilityInfo.announceForAccessibility(`Carrel: ${spoken(last.text)}`);
    setWrote(isAnswering);
  }, [wrote, isAnswering, question, last]);

  if (chat.isLoading) return <Waiting />;
  const canSend = !isAnswering && !away && !!text.trim();
  const send = () => {
    const words = typed.current.trim();
    if (!canSend || !words) return;
    atEnd.current = true;
    chat.send(words);
    type('');
    Keyboard.dismiss();
  };
  const reply = (action: 'accept' | 'decline') => {
    atEnd.current = true;
    chat.reply(question!, action);
  };
  return (
    <KeyboardAvoidingView behavior="padding" className="flex-1">
      <ScrollView
        ref={box}
        className="flex-1"
        contentContainerClassName="gap-4 px-4 py-4"
        keyboardShouldPersistTaps="handled"
        scrollEventThrottle={32}
        onScroll={({ nativeEvent: { contentSize, contentOffset, layoutMeasurement } }) => {
          atEnd.current = contentSize.height - contentOffset.y - layoutMeasurement.height < 40;
        }}
        onContentSizeChange={toEnd}
        onLayout={toEnd}
      >
        {messages.map((m, i) =>
          isPerson(m) ? (
            <View key={m.id ?? i} className="ml-8 self-end rounded-[16px] bg-tonal px-4 py-2">
              <Text accessibilityLabel={`You: ${m.text}`}>{m.text}</Text>
            </View>
          ) : m.getType() === 'ai' && m.text ? (
            <View key={m.id ?? i}>
              <Markdown source={m.text} link={AnswerLink} />
              {ends.has(m) ? (
                <View className="-ml-3.5 flex-row">
                  <IconButton
                    icon="flag"
                    label={REPORT_WORDS.title}
                    size={18}
                    color={colors['text-muted']}
                    onPress={report}
                  />
                </View>
              ) : null}
            </View>
          ) : null,
        )}
        {question ? (
          <View className="gap-3 rounded-[16px] border border-border p-4">
            <Text accessibilityLiveRegion="assertive">{question.words}</Text>
            <View className="flex-row gap-3">
              <Button
                label="Cancel"
                accessibilityHint={question.words}
                onPress={() => reply('decline')}
              />
              <Button
                label={question.action}
                variant={question.deletes ? 'danger-outline' : 'primary'}
                accessibilityHint={question.words}
                onPress={() => reply('accept')}
              />
            </View>
          </View>
        ) : null}
        {doing ? (
          <Text muted accessibilityLiveRegion="polite">
            {doing}
          </Text>
        ) : null}
        {problem ? (
          <View className="gap-3">
            <Text accessibilityLiveRegion="assertive">{problem}</Text>
            {chat.canTryAgain ? (
              <Button label="Try again" size="sm" onPress={() => void chat.again()} />
            ) : null}
          </View>
        ) : null}
      </ScrollView>
      <View className="gap-2 px-4" style={{ paddingBottom: insets.bottom + 16 }}>
        {away && !isAnswering && !problem ? (
          <Text variant="caption" muted accessibilityLiveRegion="polite">
            Offline. Connect to ask.
          </Text>
        ) : null}
        <View className="flex-row items-end rounded-[24px] bg-surface-2 pl-4">
          <TextInput
            multiline
            accessibilityLabel="Message"
            placeholder="Ask about your books"
            placeholderTextColor={colors['text-muted']}
            selectionColor={colors.primary}
            cursorColor={colors.primary}
            maxLength={20_000}
            submitBehavior="submit"
            returnKeyType="send"
            onSubmitEditing={send}
            value={text}
            onChangeText={type}
            style={{
              flex: 1,
              minHeight: 48,
              maxHeight: 160,
              paddingVertical: 12,
              paddingHorizontal: 0,
              fontFamily: FONT_FAMILY,
              fontSize: 16,
              color: colors.text,
            }}
          />
          {isAnswering ? (
            <IconButton icon="stop" label="Stop" onPress={chat.stop} />
          ) : (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Send"
              accessibilityState={{ disabled: !canSend }}
              disabled={!canSend}
              onPress={send}
              className={`h-12 w-12 items-center justify-center ${canSend ? '' : 'opacity-45'}`}
            >
              <View className="h-10 w-10 items-center justify-center rounded-full bg-primary-fill">
                <Icon name="arrowUp" size={20} color={colors['on-primary-fill']} />
              </View>
            </Pressable>
          )}
        </View>
      </View>
    </KeyboardAvoidingView>
  );
}

/** Markdown as it is said: without its marks, and of a link only the words */
const spoken = (text: string) =>
  text.replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/[*_`#>]/g, '');

/** A link in an answer. Carrel's own open here; of any other it shows where it goes, and only a tap opens it. */
function AnswerLink({ href, children }: { href: string; children: ReactNode }) {
  const { client, phone } = useSession();
  const snack = useSnackbar();
  const link = answerLink(href);
  if (!link) return children;
  if ('host' in link)
    return (
      <>
        <OutsideLink href={href}>{children}</OutsideLink>
        {` (${link.host})`}
      </>
    );
  const open = async () => {
    const page = answerPage(link.path);
    if (page.opens === 'page') return router.push(page.to);
    const { bookId } = await client.edition(page.edition);
    if (page.opens === 'reader') {
      const { edition: editionId, href, q } = page;
      return router.push({
        pathname: '/reader/[editionId]',
        params: { editionId, bookId, href, q },
      });
    }
    await playBook({ client, phone }, await client.book(bookId!), {
      editionId: page.edition,
      autoplay: false,
      ...(page.at >= 0 ? { startAtMs: page.at, visit: true } : {}),
    });
    router.push('/player');
  };
  return (
    <TextLink onPress={() => void open().catch((e: Error) => snack.show(e.message))}>
      {children}
    </TextLink>
  );
}
