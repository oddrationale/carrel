/**
 * Whether the server refuses this app as too old. It lives outside React because any request can find
 * out (the client's `onTooOld`), and one screen shows it: components/UpdateNeeded.tsx.
 */
import { API_LEVEL, API_LEVEL_HEADER } from '@carrel/client';
import { useSyncExternalStore } from 'react';

let tooOld = false;
const listeners = new Set<() => void>();

export function setAppTooOld(value: boolean) {
  if (tooOld === value) return;
  tooOld = value;
  for (const fn of listeners) fn();
}

export function useAppTooOld(): boolean {
  return useSyncExternalStore(
    (fn) => {
      listeners.add(fn);
      return () => void listeners.delete(fn);
    },
    () => tooOld,
  );
}

/** For requests that don't go through the client (covers, live updates). */
export const LEVEL_HEADERS: Record<string, string> = { [API_LEVEL_HEADER]: String(API_LEVEL) };
