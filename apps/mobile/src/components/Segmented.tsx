import { Pressable, View } from 'react-native';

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
  return (
    <View
      className={`flex-row rounded-full bg-surface-2 p-1 ${className}`}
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
            className="h-10 flex-1 flex-row items-center justify-center gap-1.5 rounded-full px-1"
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
