import { View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useAway, useLibraryLists } from '@/api/library';
import { asOf } from '@/offline/library';

import { Text } from './Text';

/** Why something can't be done now, in the sheets that have it. */
export const NEEDS_CONNECTION = 'Your server can’t be reached now. Changes need a connection.';

/** Of when the library is that shows, while the server can't be reached. Otherwise nothing. */
export function useAwayLine(): string | null {
  const { at, library } = useLibraryLists().state;
  const away = useAway();
  return away && library && at !== null
    ? `Your server can’t be reached. This is your library as of ${asOf(at)}.`
    : null;
}

/** The same at the foot of a list, where it doesn't move what is being looked at. `inTab`: above the tabs. */
export function LibraryFoot({ inTab }: { inTab?: boolean }) {
  const insets = useSafeAreaInsets();
  const line = useAwayLine();
  return line ? (
    <View
      accessibilityLiveRegion="polite"
      className="border-t border-border bg-bg px-4 pt-3"
      style={{ paddingBottom: (inTab ? 0 : insets.bottom) + 12 }}
    >
      <Text variant="caption" muted>
        {line}
      </Text>
    </View>
  ) : null;
}
