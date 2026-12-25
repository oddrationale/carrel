import { screenAwake } from '@carrel/client';
import { useFocusEffect } from 'expo-router';
import { activateKeepAwakeAsync, deactivateKeepAwake } from 'expo-keep-awake';
import { useCallback, useEffect, useId, useState } from 'react';
import { AppState } from 'react-native';

const hold = (id: string, on: boolean) =>
  void (on ? activateKeepAwakeAsync(id) : deactivateKeepAwake(id)).catch(() => {});

/** Android stops the app soon after the screen goes off, and with it a download or an upload. */
export function useAwake(busy: boolean) {
  const id = useId();
  useEffect(() => {
    if (!busy) return;
    void activateKeepAwakeAsync(id).catch(() => {});
    return () => void deactivateKeepAwake(id).catch(() => {});
  }, [busy, id]);
}

/** For the reader: see `screenAwake`. Call what it returns for every touch or page turn. */
export function useReadingAwake(playing: boolean) {
  const id = useId();
  const [screen] = useState(() => screenAwake((on) => hold(id, on)));
  useEffect(() => screen.playing(playing), [screen, playing]);
  // In front: this screen, with the app open and the phone unlocked.
  useFocusEffect(
    useCallback(() => {
      screen.shown(AppState.currentState !== 'background');
      const sub = AppState.addEventListener('change', (s) => screen.shown(s === 'active'));
      return () => {
        sub.remove();
        screen.shown(false);
      };
    }, [screen]),
  );
  return screen.touched;
}
