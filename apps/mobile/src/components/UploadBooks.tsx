import { sendingText, type Sending } from '@carrel/client';
import { getDocumentAsync } from 'expo-document-picker';
import { router } from 'expo-router';
import { ActivityIndicator, View } from 'react-native';

import { bytes, plural } from '@/lib/format';
import { sender, useSending, type PhoneFile } from '@/lib/uploads';
import { useTheme } from '@/theme/ThemeProvider';
import { useSnackbar } from '@/ui/Snackbar';

import { Button } from './Button';
import { Icon } from './Icon';
import { ProgressBar } from './ProgressBar';
import { Text } from './Text';

/** (Android knows no better kind for some, like AZW3.) */
const TYPES = [
  'application/epub+zip',
  'application/pdf',
  'application/x-mobipocket-ebook',
  'application/vnd.amazon.ebook',
  'application/vnd.amazon.mobi8-ebook',
  'application/octet-stream',
  'audio/*',
];

/** Files from this phone, or from another app: nothing is sent before they press Upload. */
export function UploadBooks() {
  const sending = useSending();
  const snack = useSnackbar();
  const chosen = sending.some((s) => s.state === 'chosen');
  const busy = sender.busy();
  const done = sending.some((s) => s.state === 'added' || s.state === 'failed');

  const choose = async () => {
    try {
      const { assets } = await getDocumentAsync({
        type: TYPES,
        multiple: true,
        copyToCacheDirectory: false,
      });
      if (assets) sender.choose(assets.map(({ uri, name, size = 0 }) => ({ uri, name, size })));
    } catch {
      snack.show('Can’t open these files. Try again.');
    }
  };

  return (
    <View className="gap-4 pt-2">
      {chosen ? null : (
        <View className="gap-4 px-4">
          <Text>Choose EPUBs, PDFs or audiobooks.</Text>
          <Text variant="caption" muted>
            If an audiobook has several files, choose them all together. Add one such book at a
            time.
          </Text>
          <Button
            label="Choose files"
            variant="primary"
            icon="file"
            onPress={() => void choose()}
          />
        </View>
      )}
      {sending.length ? (
        <View>
          {sending.map((s) => (
            <SendingRow key={s.id} item={s} />
          ))}
        </View>
      ) : null}
      {busy ? (
        <Text variant="caption" muted className="px-4">
          Keep Carrel open. Uploads pause when you leave the app or lock the screen.
        </Text>
      ) : null}
      {chosen ? (
        <View className="flex-row gap-3 px-4">
          <Button label="Upload" variant="primary" onPress={sender.start} />
          <Button label="Cancel" onPress={sender.unchoose} />
        </View>
      ) : busy || done ? (
        <View className="flex-row gap-3 px-4">
          {busy ? <Button label="Stop" size="sm" onPress={sender.stop} /> : null}
          {done ? (
            <Button label="Clear list" size="sm" variant="text" onPress={sender.clear} />
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

function SendingRow({ item: s }: { item: Sending<PhoneFile> }) {
  const { colors } = useTheme();
  const { bookId } = s;
  const size = s.files.reduce((n, f) => n + f.size, 0);
  const about = [s.files.length > 1 && plural(s.files.length, 'file'), size > 0 && bytes(size)];
  return (
    <View className="min-h-18 flex-row items-center gap-4 py-2 pl-4 pr-2">
      <View className="w-6 items-center">
        {s.state === 'failed' ? (
          <Icon name="alert" size={20} color={colors.warning} />
        ) : s.state === 'added' ? (
          <Icon name="check" size={20} color={colors.primary} />
        ) : s.state === 'chosen' ? (
          <Icon name="file" size={20} color={colors['text-muted']} />
        ) : (
          <ActivityIndicator size="small" />
        )}
      </View>
      <View className="min-w-0 flex-1 pr-2">
        <Text variant="body-strong" numberOfLines={2}>
          {s.name}
        </Text>
        <Text
          variant="caption"
          muted={s.state !== 'failed'}
          tone={s.state === 'failed' ? 'warning' : undefined}
        >
          {s.state === 'chosen' ? about.filter(Boolean).join(' · ') : sendingText(s)}
        </Text>
        {s.state === 'sending' ? <ProgressBar value={s.fraction ?? 0} className="mt-2" /> : null}
      </View>
      {s.again ? (
        <Button label="Try again" size="sm" variant="text" onPress={() => sender.again(s.id)} />
      ) : null}
      {bookId ? (
        <Button
          label="Open"
          size="sm"
          variant="text"
          onPress={() => router.push({ pathname: '/book/[id]', params: { id: bookId } })}
        />
      ) : null}
    </View>
  );
}
