import type { ReactNode } from 'react';
import { KeyboardAvoidingView, Modal, Pressable, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useTheme } from '@/theme/ThemeProvider';

import { IconButton } from './Button';
import { Text } from './Text';

export interface SheetProps {
  visible: boolean;
  onClose: () => void;
  title: string;
  note?: string;
  /** Informational / instant-choice sheets get a Close ✕; forms use footers instead. */
  closeButton?: boolean;
  children: ReactNode;
  footer?: ReactNode;
}

/** Bottom sheet (prototype `.sheet`): 28dp top radius, drag handle, scrim. */
export function Sheet({
  visible,
  onClose,
  title,
  note,
  closeButton = true,
  children,
  footer,
}: SheetProps) {
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  return (
    <Modal
      visible={visible}
      transparent
      animationType="slide"
      statusBarTranslucent
      navigationBarTranslucent
      onRequestClose={onClose}
    >
      <KeyboardAvoidingView behavior="padding" style={{ flex: 1 }}>
        <Pressable
          accessibilityLabel="Close"
          onPress={onClose}
          style={{ flex: 1, backgroundColor: colors.scrim }}
        />
        <View
          accessibilityViewIsModal
          className="rounded-t-xl bg-surface pt-2"
          style={{ paddingBottom: 24 + insets.bottom, boxShadow: '0 -4px 24px rgba(0,0,0,0.12)' }}
        >
          <View
            className="mb-3 mt-1 h-1 w-8 self-center rounded-full"
            style={{ backgroundColor: colors.outline }}
          />
          <View className="gap-1 px-6 pb-3 pt-2">
            <View className="min-h-12 flex-row items-center justify-between gap-2">
              <Text variant="title" accessibilityRole="header" className="flex-1">
                {title}
              </Text>
              {closeButton ? (
                <View className="-mr-3">
                  <IconButton icon="close" label="Close" onPress={onClose} size={22} />
                </View>
              ) : null}
            </View>
            {note ? <Text muted>{note}</Text> : null}
          </View>
          {children}
          {footer ? <View className="flex-row flex-wrap gap-3 px-6 pt-4">{footer}</View> : null}
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

export interface ChoiceOption<T extends string | number> {
  value: T;
  label: string;
  detail?: string;
}

/** Radio list sheet that applies the choice instantly (Appearance, New cards a day). */
export function ChoiceSheet<T extends string | number>({
  visible,
  onClose,
  title,
  note,
  options,
  value,
  onChange,
}: {
  visible: boolean;
  onClose: () => void;
  title: string;
  note?: string;
  options: ChoiceOption<T>[];
  value: T;
  onChange: (v: T) => void;
}) {
  const { colors } = useTheme();
  return (
    <Sheet visible={visible} onClose={onClose} title={title} note={note}>
      <View accessibilityRole="radiogroup">
        {options.map((op) => {
          const on = op.value === value;
          return (
            <Pressable
              key={String(op.value)}
              accessibilityRole="radio"
              accessibilityState={{ checked: on }}
              onPress={() => {
                onChange(op.value);
                onClose();
              }}
              android_ripple={{ color: colors['surface-2'] }}
              className="min-h-14 flex-row items-center gap-4 px-6 py-2"
            >
              <View
                className="h-5 w-5 items-center justify-center rounded-full"
                style={{ borderWidth: 2, borderColor: on ? colors.primary : colors.outline }}
              >
                {on ? <View className="h-2.5 w-2.5 rounded-full bg-primary" /> : null}
              </View>
              <View className="flex-1">
                <Text variant="body-strong">{op.label}</Text>
                {op.detail ? (
                  <Text variant="caption" muted>
                    {op.detail}
                  </Text>
                ) : null}
              </View>
            </Pressable>
          );
        })}
      </View>
    </Sheet>
  );
}
