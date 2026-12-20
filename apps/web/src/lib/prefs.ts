import { useSyncExternalStore } from 'react';

const listeners = new Set<() => void>();
function emit() {
  listeners.forEach((l) => l());
}
if (typeof window !== 'undefined') {
  window.addEventListener('storage', emit);
}

export function readPref<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem('carrel.' + key);
    if (raw == null) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export function writePref<T>(key: string, value: T) {
  try {
    localStorage.setItem('carrel.' + key, JSON.stringify(value));
  } catch {
    /* private mode */
  }
  emit();
}

/** Tiny persisted preference hook (localStorage, shared across components and tabs). */
export function usePref<T>(key: string, fallback: T): [T, (v: T) => void] {
  const raw = useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => {
      try {
        return localStorage.getItem('carrel.' + key);
      } catch {
        return null;
      }
    },
  );
  let value = fallback;
  if (raw != null) {
    try {
      value = JSON.parse(raw) as T;
    } catch {
      /* ignore */
    }
  }
  return [value, (v: T) => writePref(key, v)];
}
