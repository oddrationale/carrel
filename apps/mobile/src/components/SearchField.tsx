import { Pressable, TextInput, View } from 'react-native';

import { useTheme } from '@/theme/ThemeProvider';

import { Icon } from './Icon';
import { FONT_FAMILY } from './Text';

/** Search field (prototype `.search`): 52dp pill on surface-2. */
export function SearchField({
  value,
  onChange,
  placeholder,
}: {
  value: string;
  onChange: (s: string) => void;
  placeholder: string;
}) {
  const { colors } = useTheme();
  return (
    <View className="mx-4 h-[52px] flex-row items-center gap-2 rounded-full bg-surface-2 pl-4 pr-1">
      <Icon name="search" size={22} color={colors['text-muted']} />
      <TextInput
        value={value}
        onChangeText={onChange}
        placeholder={placeholder}
        placeholderTextColor={colors['text-muted']}
        selectionColor={colors.primary}
        cursorColor={colors.primary}
        returnKeyType="search"
        autoCorrect={false}
        accessibilityLabel={placeholder}
        style={{
          flex: 1,
          height: 48,
          fontFamily: FONT_FAMILY,
          fontSize: 16,
          color: colors.text,
          paddingVertical: 0,
          paddingHorizontal: 0,
        }}
      />
      {value ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Clear search"
          onPress={() => onChange('')}
          className="h-12 w-12 items-center justify-center"
        >
          <Icon name="close" size={20} color={colors['text-muted']} />
        </Pressable>
      ) : null}
    </View>
  );
}
