import { useState, type ComponentRef, type Ref } from 'react';
import { Pressable, TextInput, View, type TextInputProps } from 'react-native';

import { useTheme } from '@/theme/ThemeProvider';

import { Icon } from './Icon';
import { FONT_FAMILY, Text } from './Text';

export interface TextFieldProps extends TextInputProps {
  label: string;
  error?: string | null;
  hint?: string;
  /** Adds a show/hide toggle for passwords. */
  revealable?: boolean;
  ref?: Ref<ComponentRef<typeof TextInput>>;
}

/** Labelled outlined field (prototype `.field`): 14/20 500 label, 56dp box, radius-md, inline error. */
export function TextField({
  label,
  error,
  hint,
  revealable,
  secureTextEntry,
  onFocus,
  onBlur,
  ref,
  style,
  ...rest
}: TextFieldProps) {
  const { colors } = useTheme();
  const [focused, setFocused] = useState(false);
  const [revealed, setRevealed] = useState(false);
  const border = error ? colors.danger : focused ? colors.focus : colors.outline;
  return (
    <View className="gap-1.5">
      <Text variant="caption" style={{ fontWeight: '500' }}>
        {label}
      </Text>
      <View
        className="min-h-14 flex-row items-center rounded-md bg-surface"
        style={{
          borderWidth: error || focused ? 2 : 1,
          borderColor: border,
          paddingHorizontal: error || focused ? 15 : 16,
        }}
      >
        <TextInput
          ref={ref}
          accessibilityLabel={label}
          placeholderTextColor={colors['text-muted']}
          selectionColor={colors.primary}
          cursorColor={colors.primary}
          secureTextEntry={secureTextEntry && !revealed}
          onFocus={(e) => {
            setFocused(true);
            onFocus?.(e);
          }}
          onBlur={(e) => {
            setFocused(false);
            onBlur?.(e);
          }}
          {...rest}
          style={[
            {
              flex: 1,
              minHeight: 52,
              fontFamily: FONT_FAMILY,
              fontSize: 16,
              color: colors.text,
              paddingVertical: 0,
              paddingHorizontal: 0,
            },
            style,
          ]}
        />
        {revealable ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={revealed ? 'Hide password' : 'Show password'}
            onPress={() => setRevealed((r) => !r)}
            className="-mr-2 h-12 w-12 items-center justify-center"
          >
            <Icon name={revealed ? 'eyeOff' : 'eye'} size={22} color={colors['text-muted']} />
          </Pressable>
        ) : null}
      </View>
      {error ? (
        <View className="mt-0.5 flex-row items-start gap-1.5" accessibilityLiveRegion="polite">
          <View style={{ marginTop: 1 }}>
            <Icon name="alert" size={18} color={colors.danger} />
          </View>
          <Text variant="caption" tone="danger" className="flex-1">
            {error}
          </Text>
        </View>
      ) : hint ? (
        <Text variant="caption" muted>
          {hint}
        </Text>
      ) : null}
    </View>
  );
}
