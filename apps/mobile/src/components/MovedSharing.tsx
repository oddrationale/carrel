import { movedSharing, type BookSummary } from '@carrel/client';
import { useState } from 'react';
import { Pressable, View } from 'react-native';

import { useSession } from '@/session/SessionProvider';

import { CheckBox } from './CheckBox';
import { Text } from './Text';

/** From this level on, what moves into a shared book stays private unless the person says otherwise. */
const STARTS_PRIVATE = 22;

/**
 * That moving books into another changes who sees them, when it does; and into a shared book, the choice to share what
 * comes along. The tick counts for just these books and that one: with others, it's to be given again.
 */
export function useMovedSharing(from: BookSummary[], into: BookSummary | null | undefined) {
  const { client } = useSession();
  const [ticked, setTicked] = useState('');
  const these = `${from.map((b) => b.id).join()}>${into?.id ?? ''}`;
  // (An older server shares them always, and doesn't ask.)
  const canChoose = (client.serverLevel() ?? STARTS_PRIVATE) >= STARTS_PRIVATE;
  const share = canChoose && ticked === these;
  const words = into && movedSharing(from, into, share || !canChoose);
  return {
    /** For the request: only what the tick stands for on screen is ever sent. */
    share: !!into?.shared && !!words && share,
    line: words ? (
      <View>
        <Text variant="caption" accessibilityLiveRegion="polite">
          {words}
        </Text>
        {into.shared && canChoose ? (
          <Pressable
            accessibilityRole="checkbox"
            accessibilityState={{ checked: share }}
            onPress={() => setTicked(share ? '' : these)}
            className="min-h-12 flex-row items-center gap-3"
          >
            <CheckBox on={share} />
            <Text className="flex-1">{`Share ${from.length > 1 ? 'them' : 'it'} with everyone here`}</Text>
          </Pressable>
        ) : null}
      </View>
    ) : null,
  };
}
