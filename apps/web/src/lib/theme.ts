import { useEffect, useSyncExternalStore } from 'react';
import type { Theme } from '@carrel/shared';
import { setStatusBarColor } from './ios';

const mq = typeof window !== 'undefined' ? window.matchMedia('(prefers-color-scheme: dark)') : null;

export function getStoredTheme(): Theme {
  try {
    const t = localStorage.getItem('carrel.theme');
    if (t === 'light' || t === 'dark' || t === 'system') return t;
  } catch {
    /* ignore */
  }
  return 'system';
}

const listeners = new Set<() => void>();

export function applyTheme(theme: Theme) {
  try {
    localStorage.setItem('carrel.theme', theme);
  } catch {
    /* ignore */
  }
  const dark = theme === 'dark' || (theme === 'system' && !!mq?.matches);
  document.documentElement.classList.toggle('dark', dark);
  setStatusBarColor();
  listeners.forEach((l) => l());
}

mq?.addEventListener('change', () => applyTheme(getStoredTheme()));

/** True when the app is currently drawn dark. */
export function useIsDark(): boolean {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => document.documentElement.classList.contains('dark'),
  );
}

/** Keep the document theme in step with the server setting. */
export function useSyncTheme(theme: Theme | undefined) {
  useEffect(() => {
    if (theme) applyTheme(theme);
  }, [theme]);
}
