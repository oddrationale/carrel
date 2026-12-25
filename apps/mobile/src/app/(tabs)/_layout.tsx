import { Redirect } from 'expo-router';
import { TabList, TabSlot, TabTrigger, Tabs } from 'expo-router/ui';

import { usePlayerState } from '@/audio';
import { useNowPlaying } from '@/audio/nowPlaying';
import { MINI_PLAYER_SPACE, MiniPlayer } from '@/components/MiniPlayer';
import { NavBar, NavItem } from '@/components/NavBar';
import { useUploads } from '@/lib/uploads';
import { useSnackbarInset } from '@/ui/Snackbar';
import { useSession } from '@/session/SessionProvider';

/**
 * Tab shell: Library / Study / Settings. Headless expo-router tabs so the bar matches the prototype
 * exactly. The mini player sits between <TabSlot /> and the bar.
 */
export default function TabsLayout() {
  const { status } = useSession();
  useUploads();
  const { book } = useNowPlaying();
  const { idle } = usePlayerState();
  useSnackbarInset(80 + (book && !idle ? MINI_PLAYER_SPACE : 0));
  if (status === 'signedOut') return <Redirect href="/connect" />;
  return (
    <Tabs>
      <TabSlot />
      <MiniPlayer />
      <TabList asChild>
        <NavBar>
          <TabTrigger name="library" href="/library" asChild>
            <NavItem icon="library" label="Library" />
          </TabTrigger>
          <TabTrigger name="study" href="/study" asChild>
            <NavItem icon="study" label="Study" />
          </TabTrigger>
          <TabTrigger name="settings" href="/settings" asChild>
            <NavItem icon="settings" label="Settings" />
          </TabTrigger>
        </NavBar>
      </TabList>
    </Tabs>
  );
}
