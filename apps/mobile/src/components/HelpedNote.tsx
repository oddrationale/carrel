import { useQueryClient } from '@tanstack/react-query';
import { router } from 'expo-router';
import { View } from 'react-native';

import { useMe, useQueryKey } from '@/api/queries';
import { ago } from '@/lib/format';
import { useSession } from '@/session/SessionProvider';
import { useSnackbar } from '@/ui/Snackbar';

import { Button } from './Button';
import { Text } from './Text';

/** Says, until it's put away, that whoever runs the server made a link that signs in to your account. */
export function HelpedNote() {
  const { client } = useSession();
  const qc = useQueryClient();
  const key = useQueryKey();
  const snack = useSnackbar();
  const at = useMe().data?.helpedAt;
  if (!at) return null;
  const close = () =>
    client
      .helpSeen()
      .then(() => qc.invalidateQueries({ queryKey: [key, 'me'] }))
      .catch((e: unknown) => snack.show(e instanceof Error ? e.message : 'That didn’t work.'));
  return (
    <View className="mx-4 mb-4 gap-1 rounded-lg bg-tonal p-4" accessibilityLiveRegion="polite">
      <Text>Whoever runs this server made a link that signs in to your account, {ago(at)}.</Text>
      <Text variant="caption">
        If you asked for it, everything is fine. If you didn’t, ask them about it, and look for a
        device that isn’t yours.
      </Text>
      <View className="mt-2 flex-row flex-wrap gap-2">
        <Button label="Look at my devices" size="sm" onPress={() => router.push('/devices')} />
        <Button label="Close" variant="text" size="sm" onPress={() => void close()} />
      </View>
    </View>
  );
}
