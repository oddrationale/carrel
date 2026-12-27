import { router } from 'expo-router';
import { Pressable, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useAway, useLibraryLists } from '@/api/library';
import { useUpdateServer } from '@/api/queries';
import { onPhone } from '@/offline';
import { useOffline } from '@/offline/hooks';
import { asOf } from '@/offline/library';

import { Text } from './Text';

/** Why something can't be done now, in the sheets that have it. */
export const NEEDS_CONNECTION = 'Offline. Connect to make changes.';

/** Of when the library is that shows, while the server can't be reached or is too old. Otherwise nothing. */
export function useAwayLine(): string | null {
  const { at, library, tooOld } = useLibraryLists().state;
  const away = useAway();
  const updateServer = useUpdateServer();
  const why = tooOld ? `${updateServer}.` : 'Offline.';
  if (away && library && at !== null) return `${why} Last updated ${asOf(at)}.`;
  return tooOld ? why : null;
}

/**
 * The same at the foot of a list, where it doesn't move what is being looked at, with the way to what can be read
 * all the same. `inTab`: above the tabs.
 */
export function LibraryFoot({ inTab }: { inTab?: boolean }) {
  const insets = useSafeAreaInsets();
  const line = useAwayLine();
  const downloads = useOffline();
  const ready = !!line && downloads.books().some((b) => onPhone(downloads, b).ready);
  return line ? (
    <View
      accessibilityLiveRegion="polite"
      className="border-t border-border bg-bg px-4 pt-3"
      style={{ paddingBottom: (inTab ? 0 : insets.bottom) + 12 }}
    >
      {ready ? (
        // (All of it can be tapped: a few words are too small for that.)
        <Pressable accessibilityRole="button" onPress={() => router.push('/downloads')}>
          <Text variant="caption" muted>
            {line}{' '}
            <Text variant="caption" tone="primary" style={{ fontWeight: '500' }}>
              Show downloads
            </Text>
          </Text>
        </Pressable>
      ) : (
        <Text variant="caption" muted>
          {line}
        </Text>
      )}
    </View>
  ) : null;
}
