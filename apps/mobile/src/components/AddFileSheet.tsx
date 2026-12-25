import { createFileAdder, type AddFileOptions, type BookDetail } from '@carrel/client';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Pressable, View } from 'react-native';

import { useInvalidateLibrary } from '@/api/queries';
import { useAwake } from '@/lib/awake';
import { bytes } from '@/lib/format';
import { CANT_OPEN, pickFiles, sendFromPhone, uploadsTo, type PhoneFile } from '@/lib/uploads';
import { useSession } from '@/session/SessionProvider';
import { useTheme } from '@/theme/ThemeProvider';
import { useSnackbar } from '@/ui/Snackbar';

import { Button } from './Button';
import { CheckBox } from './CheckBox';
import { ProgressBar } from './ProgressBar';
import { Sheet } from './Sheet';
import { Text } from './Text';

/** Send a file from this phone to a book one sees: another format of it, or a narration. */
export function AddFileSheet({ book, onClose }: { book: BookDetail; onClose: () => void }) {
  const { phone } = useSession();
  const invalidate = useInvalidateLibrary();
  const snack = useSnackbar();
  const { colors } = useTheme();
  const latest = useRef<AddFileOptions<PhoneFile>>(null!);
  useEffect(() => {
    latest.current = {
      book,
      client: uploadsTo(),
      send: sendFromPhone,
      change: phone.howSure.change,
      say: snack.show,
      changed: () => void invalidate(),
      close: onClose,
    };
  });
  const [adder] = useState(() => createFileAdder(() => latest.current));
  const { files, share, fraction, offline, problem } = useSyncExternalStore(
    adder.subscribe,
    adder.state,
  );
  useEffect(() => adder.cancel, [adder]);
  const busy = fraction !== undefined;
  useAwake(busy);
  const choose = () =>
    void pickFiles().then(adder.choose, () => {
      onClose();
      snack.show(CANT_OPEN);
    });

  return (
    <Sheet
      visible
      // (A tap beside it doesn't throw away what was sent so far.)
      onClose={() => !busy && onClose()}
      closeButton={false}
      scroll
      title="Add file"
      footer={
        <View className="flex-1 flex-row justify-end gap-3">
          <Button label="Cancel" onPress={onClose} />
          <Button
            label="Add"
            variant="primary"
            disabled={!files.length}
            loading={busy}
            onPress={() => void adder.add()}
          />
        </View>
      }
    >
      <View className="gap-4 px-6">
        <Text>Choose an EPUB, PDF or audiobook of “{book.title}”.</Text>
        {files[0] ? (
          <View className="flex-row items-center gap-3 rounded-[12px] bg-surface-2 px-4 py-3">
            <View className="min-w-0 flex-1">
              <Text numberOfLines={1}>{files[0].name}</Text>
              <Text variant="caption" muted>
                {files.length > 1 ? `and ${files.length - 1} more · ` : ''}
                {bytes(files.reduce((n, f) => n + f.size, 0))}
              </Text>
            </View>
            {busy ? null : <Button label="Change" size="sm" variant="text" onPress={choose} />}
          </View>
        ) : (
          <Button label="Choose files" icon="file" onPress={choose} />
        )}
        {book.sharedBy || book.shared ? (
          <Pressable
            accessibilityRole="checkbox"
            accessibilityState={{ checked: share, disabled: busy }}
            disabled={busy}
            onPress={() => adder.share(!share)}
            android_ripple={{ color: colors['surface-2'] }}
            className="-mx-6 min-h-14 flex-row items-center gap-4 px-6 py-2"
          >
            <CheckBox on={share} />
            <Text className="flex-1">Share with everyone</Text>
          </Pressable>
        ) : null}
        {busy ? (
          <View className="gap-2">
            <ProgressBar value={fraction} />
            <Text variant="caption" muted accessibilityLiveRegion="polite">
              {offline
                ? 'Waiting for connection…'
                : fraction < 1
                  ? 'Uploading. Keep Carrel open.'
                  : 'Adding…'}
            </Text>
          </View>
        ) : null}
        {problem ? (
          <Text tone="danger" accessibilityRole="alert">
            {problem}
          </Text>
        ) : null}
      </View>
    </Sheet>
  );
}
