import { requireOptionalNativeModule } from 'expo';
import { AppState } from 'react-native';

import type { Carried, Carrier } from './carrier';

interface Native {
  isAvailable: boolean;
  wifiOnly: boolean;
  open(person: string, server: string, headers: Record<string, string>): void;
  add(entry: string, headers: Record<string, string>): boolean;
  remove(id: string): void;
  clear(): void;
  forget(person: string): void;
  wake(): void;
  state(): Carried;
  isOnWifi(): boolean;
  isMixed(): boolean;
  heard(id: string): void;
  addListener(event: 'change', tell: () => void): { remove(): void };
}

const native = requireOptionalNativeModule<Native>('CarrelDownloads');

/** Whatever goes wrong here, the app has to start, with the person's books. */
function safely<T>(what: () => T, otherwise: T): T {
  try {
    return what();
  } catch (error) {
    console.warn('Downloads in the background:', error);
    return otherwise;
  }
}

/** Null before Android 14, and in an app that was installed before it had this. */
export const androidCarrier: Carrier | null = native?.isAvailable
  ? {
      open: (person, server, headers) =>
        safely(() => native.open(person, server, headers), undefined),
      add(entry, headers) {
        // (`null`: nobody knows whether Android has it now, so it isn't fetched here either.)
        const taken = safely<boolean | null>(
          () => native.add(JSON.stringify(entry), headers),
          null,
        );
        if (taken) return 'yes';
        return taken === false && AppState.currentState === 'active' ? 'no' : 'later';
      },
      remove: (id) => safely(() => native.remove(id), undefined),
      clear: () => safely(() => native.clear(), undefined),
      forget: (person) => safely(() => native.forget(person), undefined),
      wake: () => safely(() => native.wake(), undefined),
      state: () =>
        safely(() => native.state(), { ids: [], isRunning: false, isWaiting: false, results: {} }),
      isOnWifi: () => safely(() => native.isOnWifi(), false),
      isMixed: () => safely(() => native.isMixed(), false),
      heard: (id) => safely(() => native.heard(id), undefined),
      get wifiOnly() {
        return safely(() => native.wifiOnly, false);
      },
      set wifiOnly(only) {
        safely(() => void (native.wifiOnly = only), undefined);
      },
      subscribe(tell) {
        const listener = safely(() => native.addListener('change', tell), null);
        return () => listener?.remove();
      },
    }
  : null;
