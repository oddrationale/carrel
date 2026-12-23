import { Pressable, View } from 'react-native';

import { useTheme } from '@/theme/ThemeProvider';

import { Icon, type IconName } from './Icon';
import { Text } from './Text';

/** One thing to do in a sheet: icon, label, and a line that says what it does when that isn't plain. */
export function SheetAction({
  icon,
  label,
  caption,
  danger,
  disabled,
  onPress,
}: {
  icon: IconName;
  label: string;
  caption?: string;
  danger?: boolean;
  disabled?: boolean;
  onPress: () => void;
}) {
  const { colors } = useTheme();
  return (
    <Pressable
      accessibilityRole="button"
      onPress={onPress}
      disabled={disabled}
      android_ripple={{ color: colors['surface-2'] }}
      className={`min-h-14 flex-row items-center gap-4 px-6 py-2 ${disabled ? 'opacity-45' : ''}`}
    >
      <Icon name={icon} size={22} color={danger ? colors.danger : colors.text} />
      <View className="flex-1">
        <Text variant="body-strong" tone={danger ? 'danger' : undefined}>
          {label}
        </Text>
        {caption ? (
          <Text variant="caption" muted>
            {caption}
          </Text>
        ) : null}
      </View>
    </Pressable>
  );
}
