import { useEffect, useState, useSyncExternalStore } from 'react';
import { AppState } from 'react-native';

import { configureAudioSession, ExpoAudioPlayer } from './expoAudio';
import type { CarrelPlayer, PlayerState } from './types';

export * from './types';

/** The app-wide player (one audiobook at a time). */
const engine = new ExpoAudioPlayer();
export const player: CarrelPlayer = engine;

/** Call once at startup (app/_layout.tsx). */
export function configureAudio() {
  configureAudioSession();
  AppState.addEventListener('change', (state) => {
    engine.setBackgrounded(state !== 'active');
  });
}

/** Subscribe a component to the player's state. */
export function usePlayerState(): PlayerState {
  return useSyncExternalStore(
    (cb) => player.subscribe((e) => e.type === 'state' && cb()),
    () => player.getState(),
    () => player.getState(),
  );
}

/**
 * What a play button shows. `on`: playing or about to, so a press pauses. `loading`: Play was pressed
 * and the sound is taking its time (a skip that is over in a moment doesn't count).
 */
export function usePlayButton(): { on: boolean; loading: boolean } {
  const { playing, waiting } = usePlayerState();
  const [late, setLate] = useState(false);
  useEffect(() => {
    if (!waiting) return;
    const t = setTimeout(() => setLate(true), 300);
    return () => {
      clearTimeout(t);
      setLate(false);
    };
  }, [waiting]);
  return { on: playing || waiting, loading: waiting && late };
}
