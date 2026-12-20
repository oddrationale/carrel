import { View } from 'react-native';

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
