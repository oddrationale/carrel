import type { TabTriggerSlotProps } from 'expo-router/ui';
import type { ComponentRef, ReactNode, Ref } from 'react';
import { Pressable, View, type ViewProps } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useTheme } from '@/theme/ThemeProvider';

import { Icon, type IconName } from './Icon';
import { Text } from './Text';

/** M3 navigation bar (prototype `.navbar`): 80dp + gesture inset, surface, hairline on top. */
export function NavBar({ children, ...props }: ViewProps & { children?: ReactNode }) {
  const insets = useSafeAreaInsets();
  return (
    <View
      {...props}
      accessibilityRole="tablist"
      className="flex-row border-t border-border bg-surface"
      style={{ height: 80 + insets.bottom, paddingTop: 12, paddingBottom: 16 + insets.bottom }}
    >
      {children}
    </View>
  );
}

type NavItemProps = TabTriggerSlotProps & { icon: IconName; label: string };

/** One destination: 64×32 tonal pill around the icon when active, 12/16 label (600 when active). */
export function NavItem({ icon, label, isFocused, ref, style: _ignored, ...props }: NavItemProps) {
  const { colors } = useTheme();
  return (
    <Pressable
      // expo-router's slot ref is typed against an older View type; it is a View ref at runtime.
      ref={ref as unknown as Ref<ComponentRef<typeof Pressable>>}
      {...props}
      accessibilityRole="tab"
      accessibilityLabel={label}
      accessibilityState={{ selected: !!isFocused }}
      // TabTrigger passes its own row style; the M3 item is a column.
      style={{ flex: 1, flexDirection: 'column', alignItems: 'center', gap: 4 }}
    >
      <View style={{ height: 32, width: 64, alignItems: 'center', justifyContent: 'center' }}>
        {/* Always mounted, only opacity toggles: on Android/Fabric, switching a rounded view's
            background from transparent to a colour drops the corner radius. */}
        <View
          pointerEvents="none"
          style={{
            position: 'absolute',
            inset: 0,
            borderRadius: 16,
            backgroundColor: colors.tonal,
            opacity: isFocused ? 1 : 0,
          }}
        />
        <Icon name={icon} size={24} color={isFocused ? colors.primary : colors['text-muted']} />
      </View>
      <Text
        variant="label"
        tone={isFocused ? 'default' : 'muted'}
        style={isFocused ? { fontWeight: '600' } : undefined}
      >
        {label}
      </Text>
    </Pressable>
  );
}
