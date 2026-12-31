/** When the reader takes the phone's volume buttons to turn pages. Otherwise they change the volume. */
export function volumeButtonsTurn(at: {
  /** The setting. */
  on: boolean;
  /** The book is showing, on a page that knows how to take a step. */
  book: boolean;
  /** A sheet is open: search and the keyboard are in one. */
  sheet: boolean;
  /** Carrel plays audio, or is about to. */
  audio: boolean;
}): boolean {
  return at.on && at.book && !at.sheet && !at.audio;
}
