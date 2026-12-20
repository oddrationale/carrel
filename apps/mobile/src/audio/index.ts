import { useSyncExternalStore } from 'react';

import { configureAudioSession, ExpoAudioPlayer } from './expoAudio';
import type { CarrelPlayer, PlayerState } from './types';

export * from './types';

/** The app-wide player (one audiobook at a time). */
export const player: CarrelPlayer = new ExpoAudioPlayer();

/** Call once at startup (app/_layout.tsx). */
export function configureAudio() {
  configureAudioSession();
}

/** Subscribe a component to the player's state. */
export function usePlayerState(): PlayerState {
  return useSyncExternalStore(
    (cb) => player.subscribe((e) => e.type === 'state' && cb()),
    () => player.getState(),
    () => player.getState(),
  );
}
