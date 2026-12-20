import { cssVars, dark, light, type Palette } from '@carrel/ui-tokens';
import * as SystemUI from 'expo-system-ui';
import { VariableContextProvider } from 'nativewind';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import { Appearance, useColorScheme } from 'react-native';

import { KEYS, storage } from '@/lib/storage';

export type ThemePreference = 'system' | 'light' | 'dark';

interface ThemeContextValue {
  /** What the user picked in Settings → Appearance (stored on this device). */
  preference: ThemePreference;
  setPreference: (p: ThemePreference) => void;
  /** The scheme actually in use. */
  scheme: 'light' | 'dark';
  /** Token colours for the active scheme, for places classNames can't reach (SVG, StatusBar, ...). */
  colors: Palette;
  /** True once the stored preference has been read. */
  ready: boolean;
}

const ThemeContext = createContext<ThemeContextValue | null>(null);

const VARS = { light: cssVars('light'), dark: cssVars('dark') };

function applyPreference(p: ThemePreference) {
  // React Native's override drives useColorScheme(), NativeWind's dark: variant and native views.
  Appearance.setColorScheme(p === 'system' ? 'unspecified' : p);
}

export function ThemeProvider({ children }: { children: ReactNode }) {
  const [preference, setPref] = useState<ThemePreference>('system');
  const [ready, setReady] = useState(false);
  const system = useColorScheme();
  const scheme: 'light' | 'dark' = system === 'dark' ? 'dark' : 'light';
  const colors = scheme === 'dark' ? dark : light;

  useEffect(() => {
    let alive = true;
    storage
      .get(KEYS.theme)
      .then((v) => {
        if (!alive) return;
        const p: ThemePreference = v === 'light' || v === 'dark' ? v : 'system';
        setPref(p);
        applyPreference(p);
      })
      .catch(() => {})
      .finally(() => alive && setReady(true));
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    // Root view colour behind screens (visible during transitions and under the keyboard).
    SystemUI.setBackgroundColorAsync(colors.bg).catch(() => {});
  }, [colors.bg]);

  const setPreference = useCallback((p: ThemePreference) => {
    setPref(p);
    applyPreference(p);
    storage.set(KEYS.theme, p).catch(() => {});
  }, []);

  const value = useMemo(
    () => ({ preference, setPreference, scheme, colors, ready }),
    [preference, setPreference, scheme, colors, ready],
  );

  return (
    <ThemeContext.Provider value={value}>
      <VariableContextProvider value={VARS[scheme]}>{children}</VariableContextProvider>
    </ThemeContext.Provider>
  );
}

export function useTheme(): ThemeContextValue {
  const ctx = useContext(ThemeContext);
  if (!ctx) throw new Error('useTheme must be used inside <ThemeProvider>');
  return ctx;
}
