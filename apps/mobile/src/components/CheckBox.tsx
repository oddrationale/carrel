import { View } from 'react-native';

import { useTheme } from '@/theme/ThemeProvider';

import { Icon } from './Icon';

/** The box of a row that can be ticked. The row itself carries the role and the state. */
export function CheckBox({ on }: { on: boolean | 'mixed' }) {
  const { colors } = useTheme();
  return (
    <View
      className="h-6 w-6 items-center justify-center"
      style={{
        borderRadius: 6,
        borderWidth: 2,
        borderColor: on ? colors['primary-fill'] : colors.outline,
        backgroundColor: on ? colors['primary-fill'] : 'transparent',
      }}
    >
      {on ? (
        <Icon
          name={on === 'mixed' ? 'minus' : 'check'}
          size={16}
          color={colors['on-primary-fill']}
          strokeWidth={3}
        />
      ) : null}
    </View>
  );
}
