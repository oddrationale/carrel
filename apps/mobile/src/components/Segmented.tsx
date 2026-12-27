import { Pressable, useWindowDimensions, View } from 'react-native';

import { useTheme } from '@/theme/ThemeProvider';

import { Text } from './Text';

/** One of a few, side by side. */
export function Segmented<T extends string>({
  label,
  value,
  onChange,
  items,
  className = '',
}: {
  /** What is chosen, for screen readers. */
  label: string;
  value: T;
  onChange: (value: T) => void;
  items: { value: T; label: string; count?: number }[];
  className?: string;
}) {
  const { colors } = useTheme();
  // Of the same width when there is room. Else as wide as their words, on a second line if need be.
  const { fontScale } = useWindowDimensions();
  const tight = items.length > 2 || fontScale > 1.15;
  return (
    <View
      className={`flex-row flex-wrap rounded-[24px] bg-surface-2 p-1 ${className}`}
      accessibilityRole="tablist"
      accessibilityLabel={label}
    >
      {items.map((it) => {
        const on = it.value === value;
        return (
          <Pressable
            key={it.value}
            accessibilityRole="tab"
            accessibilityState={{ selected: on }}
            onPress={() => onChange(it.value)}
            className={`min-h-10 flex-row items-center justify-center gap-1.5 rounded-full px-1 ${tight ? 'grow' : 'flex-1'}`}
            style={
              on
                ? { backgroundColor: colors.surface, boxShadow: '0 1px 3px rgba(0,0,0,0.14)' }
                : undefined
            }
          >
            <Text
              variant="caption"
              style={{ fontWeight: on ? '600' : '500' }}
              tone={on ? 'default' : 'muted'}
              numberOfLines={1}
            >
              {it.label}
            </Text>
            {it.count ? (
              <Text variant="caption" muted>
                {String(it.count)}
              </Text>
            ) : null}
          </Pressable>
        );
      })}
    </View>
  );
}
