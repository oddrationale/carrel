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
  wake(): void;
  state(): Carried;
  isMetered(): boolean;
  heard(id: string): void;
  addListener(event: 'change', tell: () => void): { remove(): void };
}

const native = requireOptionalNativeModule<Native>('CarrelDownloads');

/** Null before Android 14, and in an app that was installed before it had this. */
export const androidCarrier: Carrier | null = native?.isAvailable
  ? {
      open: (person, server, headers) => native.open(person, server, headers),
      add(entry, headers) {
        if (native.add(JSON.stringify(entry), headers)) return 'yes';
        return AppState.currentState === 'active' ? 'no' : 'later';
      },
      remove: (id) => native.remove(id),
      clear: () => native.clear(),
      wake: () => native.wake(),
      state: () => native.state(),
      isMetered: () => native.isMetered(),
      heard: (id) => native.heard(id),
      get wifiOnly() {
        return native.wifiOnly;
      },
      set wifiOnly(only) {
        native.wifiOnly = only;
      },
      subscribe(tell) {
        const listener = native.addListener('change', tell);
        return () => listener.remove();
      },
    }
  : null;
