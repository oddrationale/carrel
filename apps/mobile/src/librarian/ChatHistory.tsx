import { groupChats, type Chat } from '@carrel/client';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { ActivityIndicator, Alert, ScrollView, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useChats, useQueryKey } from '@/api/queries';
import { Button, IconButton } from '@/components/Button';
import { GroupLabel, ListRow } from '@/components/ListRow';
import { TopBar } from '@/components/Screen';
import { SearchField } from '@/components/SearchField';
import { Text } from '@/components/Text';
import { useSession } from '@/session/SessionProvider';
import { useTheme } from '@/theme/ThemeProvider';
import { useSnackbar } from '@/ui/Snackbar';

const when = (iso: string) => {
  const d = new Date(iso);
  return d.toDateString() === new Date().toDateString()
    ? d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
    : d.toLocaleDateString([], { day: 'numeric', month: 'short' });
};

export function ChatHistory({
  onBack,
  onOpen,
  onDeleted,
}: {
  onBack: () => void;
  onOpen: (c: Chat) => void;
  onDeleted: (id: string) => void;
}) {
  const insets = useSafeAreaInsets();
  const { client } = useSession();
  const { colors } = useTheme();
  const snack = useSnackbar();
  const qc = useQueryClient();
  const key = useQueryKey();
  const [text, setText] = useState('');
  const [query, setQuery] = useState('');
  useEffect(() => {
    const t = setTimeout(() => setQuery(text.trim()), 250);
    return () => clearTimeout(t);
  }, [text]);
  const chats = useChats(query);
  const groups = groupChats(chats.data?.items ?? []);

  const remove = (c: Chat) =>
    Alert.alert(
      'Delete this chat?',
      `“${c.title}” will be gone. Flashcards and notes made in it stay.`,
      [
        { text: 'Keep it', style: 'cancel' },
        {
          text: 'Delete',
          style: 'destructive',
          onPress: () =>
            void client
              .deleteChat(c.id)
              .then(() => {
                onDeleted(c.id);
                return qc.invalidateQueries({ queryKey: [key, 'librarian', 'chats'] });
              })
              .catch((e: unknown) =>
                snack.show(e instanceof Error ? e.message : 'Couldn’t delete it. Try again.'),
              ),
        },
      ],
    );

  return (
    <View className="flex-1 bg-bg">
      <TopBar title="Chats" onBack={onBack} />
      <SearchField value={text} onChange={setText} placeholder="Search chats" />
      <ScrollView
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{ paddingBottom: insets.bottom + 24 }}
      >
        {chats.isPending ? (
          <ActivityIndicator className="pt-10" />
        ) : chats.isError ? (
          <View className="gap-3 px-4 pt-8">
            <Text variant="heading">Chats couldn’t be loaded</Text>
            <Text muted>Check that your server is reachable, then try again.</Text>
            <Button label="Try again" onPress={() => void chats.refetch()} />
          </View>
        ) : groups.length === 0 ? (
          <Text muted className="px-4 pt-8">
            {query ? 'No chats match.' : 'No chats yet.'}
          </Text>
        ) : (
          groups.map((g) => (
            <View key={g.title}>
              <GroupLabel>{g.title}</GroupLabel>
              {g.items.map((c) => (
                <View key={c.id} className="flex-row items-center pr-1">
                  <View className="min-w-0 flex-1">
                    <ListRow
                      title={c.title}
                      caption={[c.book?.title, c.running ? 'Answering…' : when(c.lastActivityAt)]
                        .filter(Boolean)
                        .join(' · ')}
                      onPress={() => onOpen(c)}
                    />
                  </View>
                  <IconButton
                    icon="trash"
                    size={20}
                    color={colors['text-muted']}
                    label={`Delete “${c.title}”`}
                    onPress={() => remove(c)}
                  />
                </View>
              ))}
            </View>
          ))
        )}
      </ScrollView>
    </View>
  );
}
