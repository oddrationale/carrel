import { ActivityIndicator, Pressable, View, type PressableProps } from 'react-native';

import { useTheme } from '@/theme/ThemeProvider';

import { Icon, type IconName } from './Icon';
import { Text, type TextTone } from './Text';

export type ButtonVariant = 'primary' | 'outlined' | 'tonal' | 'text' | 'danger' | 'danger-outline';

const BOX: Record<ButtonVariant, string> = {
  primary: 'bg-primary-fill border border-primary-fill',
  outlined: 'border border-outline',
  tonal: 'bg-tonal border border-transparent',
  text: 'border border-transparent',
  danger: 'border border-transparent',
  'danger-outline': 'border border-danger',
};
const TONE: Record<ButtonVariant, TextTone> = {
  primary: 'on-primary-fill',
  outlined: 'default',
  tonal: 'default',
  text: 'primary',
  danger: 'danger',
  'danger-outline': 'danger',
};

export interface ButtonProps extends Omit<PressableProps, 'children' | 'style'> {
  label: string;
  variant?: ButtonVariant;
  size?: 'md' | 'sm';
  icon?: IconName;
  block?: boolean;
  loading?: boolean;
  className?: string;
  /** Lines the label may wrap to (default 1). */
  lines?: number;
}

/** M3-style pill button: min height 48 (small: 40 inside a 48 touch target). */
export function Button({
  label,
  variant = 'outlined',
  size = 'md',
  icon,
  block,
  loading,
  disabled,
  className,
  lines = 1,
  ...rest
}: ButtonProps) {
  const { colors } = useTheme();
  const tone = TONE[variant];
  const fg =
    tone === 'on-primary-fill'
      ? colors['on-primary-fill']
      : tone === 'primary'
        ? colors.primary
        : tone === 'danger'
          ? colors.danger
          : colors.text;
  const sm = size === 'sm';
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled: !!disabled, busy: !!loading }}
      disabled={disabled || loading}
      hitSlop={sm ? { top: 4, bottom: 4 } : undefined}
      android_ripple={{
        color: variant === 'primary' ? 'rgba(255,255,255,0.18)' : colors['surface-2'],
        borderless: false,
      }}
      className={`flex-row items-center justify-center gap-2 overflow-hidden rounded-full ${sm ? 'min-h-10' : 'min-h-12'} ${variant === 'text' || variant === 'danger' ? 'px-3' : sm ? 'px-4' : 'px-6'} ${BOX[variant]} ${block ? 'self-stretch' : 'self-start'} ${disabled ? 'opacity-45' : ''} ${className ?? ''}`}
      {...rest}
    >
      {loading ? (
        <ActivityIndicator size="small" color={fg} />
      ) : icon ? (
        <View>
          <Icon name={icon} size={sm ? 18 : 20} color={fg} />
        </View>
      ) : null}
      <Text
        variant={sm ? 'caption' : 'body-strong'}
        tone={tone}
        style={[
          sm ? { fontWeight: '500' } : undefined,
          lines > 1 ? { textAlign: 'center', flexShrink: 1 } : undefined,
        ]}
        numberOfLines={lines}
      >
        {label}
      </Text>
    </Pressable>
  );
}

/** 48dp round icon button. */
export function IconButton({
  icon,
  label,
  onPress,
  color,
  size = 24,
  active,
  disabled,
  seconds,
}: {
  seconds?: number;
  icon: IconName;
  label: string;
  onPress?: () => void;
  color?: string;
  size?: number;
  active?: boolean;
  disabled?: boolean;
}) {
  const { colors } = useTheme();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={disabled ? { disabled } : undefined}
      disabled={disabled}
      onPress={onPress}
      android_ripple={{ color: colors['surface-2'], borderless: true, radius: 24 }}
      className={`h-12 w-12 items-center justify-center rounded-full ${disabled ? 'opacity-45' : ''}`}
    >
      {/* See NavItem: keep the rounded tonal layer mounted and toggle opacity. */}
      <View
        pointerEvents="none"
        className="absolute inset-0 rounded-full bg-tonal"
        style={{ opacity: active ? 1 : 0 }}
      />
      <Icon
        seconds={seconds}
        name={icon}
        size={size}
        color={color ?? (active ? colors.primary : colors.text)}
      />
    </Pressable>
  );
}
