import { useEffect, useRef, useState, type ReactNode } from 'react';
import {
  Animated,
  Easing,
  KeyboardAvoidingView,
  Modal,
  Pressable,
  ScrollView,
  useWindowDimensions,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useTheme } from '@/theme/ThemeProvider';
import { useReducedMotion } from '@/ui/useReducedMotion';

import { IconButton } from './Button';
import { Text } from './Text';

export interface SheetProps {
  visible: boolean;
  onClose: () => void;
  title: string;
  note?: string;
  /** Informational / instant-choice sheets get a Close ✕; forms use footers instead. */
  closeButton?: boolean;
  /** As a function: a list that is as long as it likes. It scrolls, with the heading it is given at its top. */
  children: ReactNode | ((heading: ReactNode) => ReactNode);
  footer?: ReactNode;
  /**
   * What it says scrolls, title and all, when it is longer than the screen: with large text, long titles, or the phone
   * on its side. The footer stays in reach.
   */
  scroll?: boolean;
}

/** How long the page dims before the sheet starts to move, and how long each part takes. */
const DIM_MS = 140;
const SLIDE_DELAY_MS = 60;
const SLIDE_MS = 260;
const LEAVE_MS = 180;
/** A strong ease-out: quick to answer the tap, gentle to land. */
const EASE_OUT = Easing.bezier(0.23, 1, 0.32, 1);

/**
 * Bottom sheet (prototype `.sheet`): 28dp top radius, drag handle, scrim. The scrim covers the whole
 * screen and fades in where it is; only the sheet slides up over it. Closing keeps the last content on
 * screen until the sheet is gone.
 */
export function Sheet(props: SheetProps) {
  const { visible, onClose } = props;
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const reduced = useReducedMotion();
  const { height: screen } = useWindowDimensions();
  const [mounted, setMounted] = useState(visible);
  const [height, setHeight] = useState(0);
  const [kept, setKept] = useState(props);
  const dim = useRef(new Animated.Value(0)).current;
  const up = useRef(new Animated.Value(0)).current;
  if (visible && !mounted) setMounted(true);
  if (visible && kept !== props) setKept(props);

  // The slide starts once the sheet has been laid out and its height is known.
  const measured = height > 0;
  useEffect(() => {
    if (!mounted) return;
    if (visible) {
      if (!measured) return;
      const run = Animated.parallel([
        Animated.timing(dim, {
          toValue: 1,
          duration: DIM_MS,
          easing: EASE_OUT,
          useNativeDriver: true,
        }),
        Animated.timing(up, {
          toValue: 1,
          duration: reduced ? 0 : SLIDE_MS,
          delay: reduced ? 0 : SLIDE_DELAY_MS,
          easing: EASE_OUT,
          useNativeDriver: true,
        }),
      ]);
      run.start();
      return () => run.stop();
    }
    const run = Animated.parallel([
      Animated.timing(dim, { toValue: 0, duration: LEAVE_MS, useNativeDriver: true }),
      Animated.timing(up, {
        toValue: 0,
        duration: reduced ? 0 : LEAVE_MS,
        easing: EASE_OUT,
        useNativeDriver: true,
      }),
    ]);
    run.start(({ finished }) => {
      if (!finished) return;
      setMounted(false);
      setHeight(0);
    });
    return () => run.stop();
  }, [mounted, visible, measured, reduced, dim, up]);

  if (!mounted && !visible) return null;
  const { title, note, closeButton = true, children, footer, scroll } = visible ? props : kept;
  const heading = (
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
  );
  const list = typeof children === 'function';
  const said = list ? (
    children(heading)
  ) : (
    <>
      {heading}
      {children}
    </>
  );
  return (
    <Modal
      visible
      transparent
      animationType="none"
      statusBarTranslucent
      navigationBarTranslucent
      onRequestClose={onClose}
    >
      <Animated.View
        pointerEvents="none"
        style={{ position: 'absolute', inset: 0, backgroundColor: colors.scrim, opacity: dim }}
      />
      <KeyboardAvoidingView
        behavior="padding"
        style={{ flex: 1 }}
        pointerEvents={visible ? 'auto' : 'none'}
      >
        <Pressable accessibilityLabel="Close" onPress={onClose} style={{ flex: 1 }} />
        <Animated.View
          onLayout={(e) => setHeight(e.nativeEvent.layout.height)}
          style={{
            // Not drawn until it moves: Android lays the window out twice, and the first is off by the bars.
            opacity: up.interpolate({ inputRange: [0, 0.01, 1], outputRange: [0, 1, 1] }),
            transform: [
              { translateY: up.interpolate({ inputRange: [0, 1], outputRange: [height, 0] }) },
            ],
          }}
        >
          <View
            accessibilityViewIsModal
            className="rounded-t-xl bg-surface pt-2"
            style={{
              paddingBottom: 24 + insets.bottom,
              boxShadow: '0 -4px 24px rgba(0,0,0,0.12)',
              // (Some of the page stays to be seen, and to be tapped to close it.)
              ...(scroll || list ? { maxHeight: screen - insets.top - 24 } : {}),
            }}
          >
            <View
              className="mb-3 mt-1 h-1 w-8 self-center rounded-full"
              style={{ backgroundColor: colors.outline }}
            />
            {scroll && !list ? (
              <ScrollView
                style={{ flexGrow: 0, flexShrink: 1 }}
                keyboardShouldPersistTaps="handled"
              >
                {said}
              </ScrollView>
            ) : (
              said
            )}
            {footer ? <View className="flex-row flex-wrap gap-3 px-6 pt-4">{footer}</View> : null}
          </View>
        </Animated.View>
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
