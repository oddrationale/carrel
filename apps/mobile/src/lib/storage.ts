import * as SecureStore from 'expo-secure-store';

/** Small key/value store on top of expo-secure-store (keys: letters, digits, ".", "-", "_"). */
export const storage = {
  get: (key: string) => SecureStore.getItemAsync(key),
  /** Read at once, for the player: it has to know before it starts. */
  getNow: (key: string) => SecureStore.getItem(key),
  set: (key: string, value: string) => SecureStore.setItemAsync(key, value),
  remove: (key: string) => SecureStore.deleteItemAsync(key),
  async getJSON<T>(key: string): Promise<T | null> {
    const raw = await SecureStore.getItemAsync(key);
    if (!raw) return null;
    try {
      return JSON.parse(raw) as T;
    } catch {
      return null;
    }
  },
  setJSON: (key: string, value: unknown) => SecureStore.setItemAsync(key, JSON.stringify(value)),
};

export const KEYS = {
  /** The last one that was chosen. Who is signed in is in session/session-store.ts. */
  serverUrl: 'carrel.serverUrl',
  /** A code by email that was asked for: lib/pendingEmail.ts */
  pendingEmail: 'carrel.pendingEmail',
  /** Reading places that an app from before 0.14 couldn't send: offline/index.ts */
  unsavedPlaces: 'carrel.unsavedPlaces',
  /** An answer to a card that may not have arrived: lib/unsureAnswer.ts */
  unsureAnswer: 'carrel.unsureAnswer',
  theme: 'carrel.theme',
  readerTheme: 'carrel.readerTheme',
  readerFontSize: 'carrel.readerFontSize',
  readerFlow: 'carrel.readerFlow',
  readerPdfFit: 'carrel.readerPdfFit',
  readerPdfPictures: 'carrel.readerPdfPictures',
  readerVolumeButtons: 'carrel.readerVolumeButtons',
  booksView: 'carrel.booksView',
  booksSort: 'carrel.booksSort',
  /** The last chosen speed; a book's own has `.<bookId>` after it. */
  playbackRate: 'carrel.playbackRate',
  skipBack: 'carrel.skipBack',
  skipForward: 'carrel.skipForward',
  /** Whether they were asked about notifications: lib/askToNotify.ts */
  askedToNotify: 'carrel.askedToNotify',
} as const;
