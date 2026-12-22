import { useFocusEffect } from 'expo-router';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { AccessibilityInfo, Animated, Pressable, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Text } from '@/components/Text';
import { useTheme } from '@/theme/ThemeProvider';

/**
 * M3 snackbar on the inverse surface (wiki: Design-decisions): 4 s without an action, 10 s with one.
 * Screens tell it how much bottom chrome they have (nav bar, mini player) with useSnackbarInset.
 * Sheets are native modals, so a snackbar is never drawn over one.
 */
interface SnackOptions {
  action?: string;
  onAction?: () => void;
  /** Called when the snackbar goes away without its action being used. */
  onDismiss?: () => void;
  duration?: number;
}
interface Snack extends SnackOptions {
  id: number;
  message: string;
}
interface SnackbarContextValue {
  show: (message: string, opts?: SnackOptions) => void;
  setInset: (px: number) => void;
}

const SnackbarContext = createContext<SnackbarContextValue | null>(null);
/** Apart from the other context, so showing one doesn't redraw every screen that can show one. */
const ShowingContext = createContext(false);

export function SnackbarProvider({ children }: { children: ReactNode }) {
  const [snack, setSnack] = useState<Snack | null>(null);
  const [inset, setInset] = useState(0);
  const insets = useSafeAreaInsets();
  const { colors } = useTheme();
  const anim = useRef(new Animated.Value(0)).current;
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const current = useRef<Snack | null>(null);
  const seq = useRef(0);

  const close = useCallback(
    (viaAction: boolean) => {
      const s = current.current;
      if (!s) return;
      current.current = null;
      if (timer.current) clearTimeout(timer.current);
      if (!viaAction) s.onDismiss?.();
      Animated.timing(anim, { toValue: 0, duration: 150, useNativeDriver: true }).start(() => {
        setSnack((cur) => (cur?.id === s.id ? null : cur));
      });
    },
    [anim],
  );

  const show = useCallback(
    (message: string, opts: SnackOptions = {}) => {
      // A new snackbar replaces the old one; the old one counts as dismissed.
      if (current.current) {
        const prev = current.current;
        current.current = null;
        if (timer.current) clearTimeout(timer.current);
        prev.onDismiss?.();
      }
      const s: Snack = { id: ++seq.current, message, ...opts };
      current.current = s;
      setSnack(s);
      anim.setValue(0);
      Animated.timing(anim, { toValue: 1, duration: 180, useNativeDriver: true }).start();
      AccessibilityInfo.announceForAccessibility(message);
      timer.current = setTimeout(
        () => close(false),
        opts.duration ?? (opts.action ? 10_000 : 4_000),
      );
    },
    [anim, close],
  );

  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );

  const value = useMemo(() => ({ show, setInset }), [show]);

  return (
    <SnackbarContext.Provider value={value}>
      <ShowingContext.Provider value={!!snack}>{children}</ShowingContext.Provider>
      {snack ? (
        <Animated.View
          pointerEvents="box-none"
          style={{
            position: 'absolute',
            left: 12,
            right: 12,
            bottom: insets.bottom + 12 + inset,
            opacity: anim,
            transform: [
              { translateY: anim.interpolate({ inputRange: [0, 1], outputRange: [16, 0] }) },
            ],
          }}
        >
          <View
            accessibilityLiveRegion="polite"
            className="min-h-12 flex-row items-center gap-2 rounded-sm pl-4 pr-2"
            style={{ backgroundColor: colors.inverse, boxShadow: '0 3px 10px rgba(0,0,0,0.25)' }}
          >
            <Text
              variant="caption"
              tone="on-inverse"
              className="flex-1 py-3"
              style={{ color: colors['on-inverse'] }}
            >
              {snack.message}
            </Text>
            {snack.action ? (
              <Pressable
                accessibilityRole="button"
                onPress={() => {
                  close(true);
                  snack.onAction?.();
                }}
                className="min-h-12 justify-center px-3"
                onFocus={() => {
                  // Pause while focused (TalkBack / keyboard).
                  if (timer.current) clearTimeout(timer.current);
                }}
              >
                <Text
                  variant="body-strong"
                  tone="none"
                  style={{ color: colors['inverse-action'], fontSize: 14 }}
                >
                  {snack.action}
                </Text>
              </Pressable>
            ) : null}
          </View>
        </Animated.View>
      ) : null}
    </SnackbarContext.Provider>
  );
}

export function useSnackbar() {
  const ctx = useContext(SnackbarContext);
  if (!ctx) throw new Error('useSnackbar outside SnackbarProvider');
  return ctx;
}

/** Whether a snackbar is on screen; a floating button makes way for it. */
export const useSnackbarShowing = () => useContext(ShowingContext);

/** Reserve bottom space (above the safe area) for this screen's chrome while it is focused. */
export function useSnackbarInset(px: number) {
  const { setInset } = useSnackbar();
  useFocusEffect(
    useCallback(() => {
      setInset(px);
      return () => setInset(0);
    }, [px, setInset]),
  );
}
