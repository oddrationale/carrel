import { chatToResume } from '@carrel/client';
import { router, useIsFocused, useLocalSearchParams } from 'expo-router';
import { useEffect, useState } from 'react';
import { ActivityIndicator, BackHandler, KeyboardAvoidingView, View } from 'react-native';

import { ChatHistory } from '@/librarian/ChatHistory';
import { Conversation } from '@/librarian/Conversation';
import { useLibrarian } from '@/librarian/entry';
import { ScopeLine } from '@/librarian/ScopeLine';
import { IconButton } from '@/components/Button';
import { TopBar } from '@/components/Screen';
import { useSession } from '@/session/SessionProvider';

/** `key` changes when another conversation starts. */
export interface OpenChat {
  key: string;
  chatId?: string;
  book?: { id: string; title: string };
}

let keys = 0;
const open = (chat: Omit<OpenChat, 'key'>): OpenChat => ({ ...chat, key: `chat-${++keys}` });

/** The librarian: a chat about a book (`bookId`) or the library, and the earlier chats. */
export default function LibrarianScreen() {
  const { bookId, bookTitle } = useLocalSearchParams<{ bookId?: string; bookTitle?: string }>();
  const { client } = useSession();
  const { name } = useLibrarian();
  const focused = useIsFocused();
  const [chat, setChat] = useState<OpenChat | null>(null);
  const [history, setHistory] = useState(false);

  useEffect(() => {
    let gone = false;
    const book = bookId ? { id: bookId, title: bookTitle ?? '' } : undefined;
    void client
      .chats(bookId ? { bookId } : {})
      .then((r) => chatToResume(r.items, bookId))
      .catch(() => undefined)
      .then((last) => {
        if (gone) return;
        setChat(open({ ...(last ? { chatId: last.id } : {}), ...(book ? { book } : {}) }));
      });
    return () => {
      gone = true;
    };
  }, [client, bookId, bookTitle]);

  // Back goes from the chat list to the chat first.
  useEffect(() => {
    if (!history || !focused) return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      setHistory(false);
      return true;
    });
    return () => sub.remove();
  }, [history, focused]);

  const fresh = () => setChat(open(chat?.book ? { book: chat.book } : {}));

  return (
    <KeyboardAvoidingView behavior="padding" style={{ flex: 1 }} className="bg-bg">
      {history ? (
        <ChatHistory
          onBack={() => setHistory(false)}
          onOpen={(c) => {
            setChat(open({ chatId: c.id, ...(c.book ? { book: c.book } : {}) }));
            setHistory(false);
          }}
          onDeleted={(id) => {
            if (id === chat?.chatId) fresh();
          }}
        />
      ) : chat ? (
        <Conversation
          key={chat.key}
          chat={chat}
          name={name}
          onStarted={(chatId) =>
            setChat((c) => (c?.key === chat.key && c.chatId !== chatId ? { ...c, chatId } : c))
          }
          header={(scope) => (
            <TopBar
              title={name}
              subtitle={<ScopeLine {...scope} name={name} />}
              onBack={() => router.back()}
              actions={
                <>
                  <IconButton
                    icon="history"
                    label="Earlier chats"
                    onPress={() => setHistory(true)}
                  />
                  <IconButton icon="plus" label="New chat" onPress={fresh} />
                </>
              }
            />
          )}
        />
      ) : (
        <View className="flex-1">
          <TopBar title={name} onBack={() => router.back()} />
          <ActivityIndicator className="pt-10" />
        </View>
      )}
    </KeyboardAvoidingView>
  );
}
