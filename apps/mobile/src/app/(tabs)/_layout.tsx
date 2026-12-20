import { Redirect } from 'expo-router';
import { TabList, TabSlot, TabTrigger, Tabs } from 'expo-router/ui';

import { NavBar, NavItem } from '@/components/NavBar';
import { useSession } from '@/session/SessionProvider';

/**
 * Tab shell: Library / Study / Settings. Headless expo-router tabs so the bar matches the prototype
 * exactly. The mini player (next phase) goes between <TabSlot /> and the bar.
 */
export default function TabsLayout() {
  const { status } = useSession();
  if (status === 'signedOut') return <Redirect href="/connect" />;
  return (
    <Tabs>
      <TabSlot />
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
