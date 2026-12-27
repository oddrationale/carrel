import type { ReactNode } from 'react';
import { Pressable, View } from 'react-native';

import { useTheme } from '@/theme/ThemeProvider';

import { Icon } from './Icon';
import { Text, type TextTone } from './Text';

export interface ListRowProps {
  title: string;
  /** 0: all of it, however long */
  titleLines?: number;
  caption?: ReactNode;
  /** Muted value shown before the chevron (e.g. "20", "System"). */
  value?: string;
  /** Extra trailing content (badge, switch). */
  trailing?: ReactNode;
  /** 40dp leading slot (thumbnail, folder icon). */
  leading?: ReactNode;
  chevron?: boolean;
  tall?: boolean;
  tone?: TextTone;
  disabled?: boolean;
  onPress?: () => void;
  accessibilityRole?: 'button' | 'switch' | 'radio';
  accessibilityState?: { checked?: boolean; disabled?: boolean; selected?: boolean };
  /** Horizontal inset; sheets use 24. */
  inset?: 16 | 24;
}

/** List row (prototype `.row`): 56dp (tall 72), 16dp inset, body-strong title + caption. */
export function ListRow({
  title,
  titleLines = 2,
  caption,
  value,
  trailing,
  leading,
  chevron,
  tall,
  tone,
  disabled,
  onPress,
  accessibilityRole,
  accessibilityState,
  inset = 16,
}: ListRowProps) {
  const { colors } = useTheme();
  const content = (
    <>
      {leading ? <View className="w-10 items-center">{leading}</View> : null}
      <View className="min-w-0 flex-1">
        <Text variant="body-strong" tone={tone} numberOfLines={titleLines}>
          {title}
        </Text>
        {typeof caption === 'string' ? (
          <Text variant="caption" muted>
            {caption}
          </Text>
        ) : (
          caption
        )}
      </View>
      {trailing}
      {value ? (
        <Text variant="caption" muted numberOfLines={1}>
          {value}
        </Text>
      ) : null}
      {chevron ? <Icon name="chevronRight" size={20} color={colors['text-muted']} /> : null}
    </>
  );
  const cls = `w-full flex-row items-center gap-4 py-2 ${tall ? 'min-h-18' : 'min-h-14'} ${disabled ? 'opacity-45' : ''}`;
  const pad = { paddingHorizontal: inset };
  if (!onPress) {
    return (
      <View
        className={cls}
        style={pad}
        accessibilityRole={accessibilityRole}
        accessibilityState={{ disabled, ...accessibilityState }}
      >
        {content}
      </View>
    );
  }
  return (
    <Pressable
      className={cls}
      style={pad}
      onPress={onPress}
      disabled={disabled}
      accessibilityRole={accessibilityRole ?? 'button'}
      accessibilityState={{ disabled, ...accessibilityState }}
      android_ripple={{ color: colors['surface-2'] }}
    >
      {content}
    </Pressable>
  );
}

/** Section label (prototype `.group-label`): 14/20 600 muted, 24 top / 8 bottom. */
export function GroupLabel({ children }: { children: string }) {
  return (
    <Text variant="group-label" muted className="px-4 pb-2 pt-6" accessibilityRole="header">
      {children}
    </Text>
  );
}

/** Small tag (prototype `.tag`), e.g. "2 need a look" (warn) or "8 due" (accent). */
export function Tag({
  label,
  kind = 'default',
}: {
  label: string;
  kind?: 'default' | 'accent' | 'warn';
}) {
  const box =
    kind === 'warn' ? 'border border-warning' : kind === 'accent' ? 'bg-tonal' : 'bg-surface-2';
  return (
    <View className={`h-6 justify-center rounded-sm px-2 ${box}`}>
      <Text
        variant="label"
        tone={kind === 'warn' ? 'warning' : kind === 'accent' ? 'default' : 'muted'}
      >
        {label}
      </Text>
    </View>
  );
}
