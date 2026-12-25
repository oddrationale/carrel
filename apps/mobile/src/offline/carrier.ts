/**
 * Android's own way to download, which goes on when the app is closed (modules/carrel-downloads). It has one queue,
 * for the person who is signed in and their server, and gives each file its name once size and checksum are right.
 */
export interface Carrier {
  /** What it has for someone else, or from another server, goes. The rest goes on. */
  open(person: string, server: string, headers: Record<string, string>): void;
  /** `later`: only an app on the screen may ask. `no`: Android doesn't do it, and has nothing of it. */
  add(entry: Entry, headers: Record<string, string>): 'yes' | 'later' | 'no';
  /** Once this returns, nothing of it is written any more. */
  remove(editionId: string): void;
  /** The same for everything. The sign-in it had goes too. */
  clear(): void;
  /** Someone's books were removed from this phone: what it still had to tell them goes too. */
  forget(person: string): void;
  /** What waits tries again now. */
  wake(): void;
  state(): Carried;
  /** What a result says was done, and is written down. Until then it is told again. */
  heard(editionId: string): void;
  /** Not on mobile data. */
  wifiOnly: boolean;
  /** Whether the phone is on Wi-Fi now (or on a cable) and nothing else, for what the app fetches itself. */
  isOnWifi(): boolean;
  /** Whether there is a VPN that uses Wi-Fi and mobile data. */
  isMixed(): boolean;
  subscribe(tell: () => void): () => void;
}

export interface Entry {
  /** The edition. */
  id: string;
  title: string;
  /** The size of its files that are here already, for how far it is. */
  had: number;
  /** `tag`: the start of its SHA-256. */
  items: { url: string; part: string; path: string; size: number; tag: string }[];
}

export interface Carried {
  /** In order: while it is running, it is at the first. */
  ids: string[];
  isRunning: boolean;
  /** Between two tries. */
  isWaiting: boolean;
  /**
   * Why these aren't in `ids` any more, by edition. Whole ones are seen by their files. `cancelled` is also there
   * after `clear`, once the same person is back.
   */
  results: Record<string, string>;
}
