import {
  ApiError,
  lastPage,
  MAX_REPORT_TEXT,
  MAX_SCREENSHOT_BYTES,
  REPORT_WORDS as WORDS,
} from '@carrel/client';
import { useMutation } from '@tanstack/react-query';
import Constants from 'expo-constants';
import * as Device from 'expo-device';
import * as DocumentPicker from 'expo-document-picker';
import { File } from 'expo-file-system';
import { Image } from 'expo-image';
import { router, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { KeyboardAvoidingView, ScrollView, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useServerStatus } from '@/api/queries';
import { Button } from '@/components/Button';
import { GroupLabel, ListRow } from '@/components/ListRow';
import { TopBar } from '@/components/Screen';
import { Text } from '@/components/Text';
import { TextField } from '@/components/TextField';
import { useSession } from '@/session/SessionProvider';
import { useSnackbar } from '@/ui/Snackbar';

const PICTURES = ['image/png', 'image/jpeg', 'image/webp'];

/** Settings → Report a problem: what went wrong, a screenshot if they like, and everything else that goes along. */
export default function ReportScreen() {
  const insets = useSafeAreaInsets();
  const { client } = useSession();
  const status = useServerStatus();
  const snack = useSnackbar();
  // Which book or what it is about, when it was opened from there.
  const { about } = useLocalSearchParams<{ about?: string }>();
  const [text, setText] = useState(about ? `${about}\n` : '');
  const [picture, setPicture] = useState<string | null>(null);
  const [wrong, setWrong] = useState<string | null>(null);
  const [page] = useState(lastPage);
  const appVersion = Constants.expoConfig?.version ?? '';
  // (The model, never the name someone gave their phone.)
  const system = `${Device.modelName ?? 'Phone'} · Android ${Device.osVersion ?? ''}`.slice(0, 80);

  const send = useMutation({
    // Offline it says so at once, and the text stays: nothing waits to be sent later.
    networkMode: 'always',
    mutationFn: async () => {
      const screenshot = picture
        ? (await client.upload('screenshot', await new File(picture).bytes())).id
        : undefined;
      await client.reportProblem({ text, page, system, appVersion, screenshot });
    },
    onSuccess: () => {
      snack.show(WORDS.sent);
      router.back();
    },
    onError: (e) =>
      setWrong(
        e instanceof ApiError ? e.message : 'Can’t reach the server. Check your connection.',
      ),
  });

  async function choose() {
    const picked = await DocumentPicker.getDocumentAsync({
      type: PICTURES,
      copyToCacheDirectory: true,
    });
    const file = picked.assets?.[0];
    if (!file) return;
    if ((file.size ?? 0) > MAX_SCREENSHOT_BYTES) return setWrong(WORDS.tooLarge);
    setWrong(null);
    setPicture(file.uri);
  }

  return (
    <KeyboardAvoidingView behavior="padding" style={{ flex: 1 }} className="bg-bg">
      <TopBar title={WORDS.title} onBack={() => router.back()} />
      <ScrollView
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{ paddingBottom: insets.bottom + 32 }}
      >
        <View className="gap-4 px-4">
          <Text variant="caption" muted>
            {WORDS.whoSees}
          </Text>
          <TextField
            label={WORDS.field}
            value={text}
            onChangeText={setText}
            maxLength={MAX_REPORT_TEXT}
            multiline
            style={{ minHeight: 140, paddingVertical: 14, textAlignVertical: 'top' }}
          />
          {picture ? (
            <View className="gap-2">
              <Image
                source={{ uri: picture }}
                accessibilityLabel="Your screenshot"
                contentFit="contain"
                contentPosition="left"
                style={{ height: 240 }}
              />
              <Button label={WORDS.removeScreenshot} size="sm" onPress={() => setPicture(null)} />
            </View>
          ) : (
            <Button label={WORDS.addScreenshot} size="sm" onPress={() => void choose()} />
          )}
        </View>

        <GroupLabel>{WORDS.alsoSent}</GroupLabel>
        <ListRow title={WORDS.appVersion} value={appVersion} />
        <ListRow title={WORDS.serverVersion} value={status.data?.version ?? '…'} />
        <ListRow title="Phone" value={system} />
        <ListRow title={WORDS.page} value={page} />

        <View className="gap-3 px-4 pt-4">
          {wrong ? (
            <Text variant="caption" tone="danger" accessibilityLiveRegion="polite">
              {wrong}
            </Text>
          ) : null}
          <Button
            label={WORDS.send}
            variant="primary"
            disabled={!text.trim()}
            loading={send.isPending}
            onPress={() => {
              setWrong(null);
              send.mutate();
            }}
          />
        </View>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}
