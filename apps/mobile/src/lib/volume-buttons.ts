import { requireOptionalNativeModule, type NativeModule } from 'expo';
import { useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useRef } from 'react';
import { AppState } from 'react-native';

type Events = { press: (event: { dir: 1 | -1 }) => void };

const native =
  requireOptionalNativeModule<InstanceType<typeof NativeModule<Events>>>('CarrelVolume');

/**
 * While `take` is true, this screen is in front and the app is open, the volume buttons call `press` instead of
 * changing the volume (modules/carrel-volume).
 */
export function useVolumeButtons(take: boolean, press: (dir: 1 | -1) => void) {
  const latest = useRef(press);
  useEffect(() => {
    latest.current = press;
  });
  useFocusEffect(
    useCallback(() => {
      if (!take || !native) return;
      let presses: { remove(): void } | undefined;
      const follow = (state: string | null | undefined) => {
        presses?.remove();
        presses =
          state === 'active'
            ? native.addListener('press', ({ dir }) => latest.current(dir))
            : undefined;
      };
      follow(AppState.currentState);
      const app = AppState.addEventListener('change', follow);
      return () => {
        app.remove();
        presses?.remove();
      };
    }, [take]),
  );
}
