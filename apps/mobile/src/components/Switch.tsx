import { Pressable, View } from 'react-native';

import { Text } from './Text';

/** M3 switch visual (52×32), prototype `.switch`. Put it inside a ListRow with accessibilityRole="switch". */
export function SwitchVisual({ on }: { on: boolean }) {
  return on ? (
    <View className="h-8 w-[52px] justify-center rounded-full bg-primary">
      <View className="ml-6 h-6 w-6 rounded-full bg-on-primary" />
    </View>
  ) : (
    <View className="h-8 w-[52px] justify-center rounded-full border-2 border-switch-off bg-surface-2">
      <View className="ml-[6px] h-4 w-4 rounded-full bg-switch-off" />
    </View>
  );
}

/** A setting in a sheet: its name and the switch, which is pressed as one. */
export function SwitchRow({
  label,
  on,
  onChange,
}: {
  label: string;
  on: boolean;
  onChange: (on: boolean) => void;
}) {
  return (
    <Pressable
      accessibilityRole="switch"
      accessibilityState={{ checked: on }}
      onPress={() => onChange(!on)}
      className="min-h-14 flex-row items-center gap-4"
    >
      <Text variant="body-strong" className="flex-1">
        {label}
      </Text>
      <SwitchVisual on={on} />
    </Pressable>
  );
}
