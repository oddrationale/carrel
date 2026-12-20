import { Pressable } from 'react-native';

import { useTheme } from '@/theme/ThemeProvider';

import { Icon, type IconName } from './Icon';
import { Text } from './Text';

/** Outlined filter/assist chip (prototype `.chip`): 36dp, pill, 1px outline. */
export function Chip({
  label,
  icon,
  onPress,
  selected,
}: {
  label: string;
  icon?: IconName;
  onPress?: () => void;
  selected?: boolean;
}) {
  const { colors } = useTheme();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ selected: !!selected }}
      onPress={onPress}
      hitSlop={{ top: 6, bottom: 6 }}
      className="h-9 flex-row items-center gap-2 rounded-full px-4"
      style={{
        borderWidth: 1,
        borderColor: colors.outline,
        backgroundColor: selected ? colors.tonal : 'transparent',
      }}
    >
      {icon ? <Icon name={icon} size={18} color={colors.text} /> : null}
      <Text variant="caption" style={{ fontWeight: '500' }}>
        {label}
      </Text>
    </Pressable>
  );
}
