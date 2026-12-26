import { isRefused, type AudioResponse, type Locator } from '@carrel/client';

/**
 * A place in an audiobook, by the file and the time in it. An audiobook can get another chapter, or a new
 * recording of one, while an older copy still plays. The milliseconds from the start of the book then mean
 * something else, and this doesn't. It stays on the phone: the server only gets `audioMs`.
 */
interface InFile {
  id: string;
  ms: number;
  /** The file before it. */
  after?: string;
}
export type AudioPlace = Locator & { inFile?: InFile };

type Tracks = AudioResponse['tracks'];

/** The place at `ms` of these tracks. */
export function audioPlace(editionId: string, tracks: Tracks, ms: number): AudioPlace {
  const next = tracks.findIndex((t) => t.startMs > ms);
  const index = (next === -1 ? tracks.length : next) - 1;
  const track = tracks[index];
  if (!track) return { editionId, audioMs: ms };
  const after = tracks[index - 1]?.fileId;
  const inFile = { id: track.fileId, ms: ms - track.startMs, ...(after ? { after } : {}) };
  return { editionId, audioMs: ms, inFile };
}

/** Where that is in these tracks. In a file that was replaced: at the start of the new one, as on the server. */
export function msIn(tracks: Tracks, place: AudioPlace): number | undefined {
  const { inFile } = place;
  if (!inFile) return place.audioMs;
  const track = tracks.find((t) => t.fileId === inFile.id);
  if (track) return track.startMs + inFile.ms;
  const before = tracks.find((t) => t.fileId === inFile.after);
  return before ? before.startMs + before.durationMs : 0;
}

/** The files that the server has for an audiobook now, asked for once. Null: it can't be opened there. */
export function askOnce(ask: (editionId: string) => Promise<AudioResponse>) {
  const asked = new Map<string, Promise<AudioResponse | null>>();
  return (editionId: string) => {
    const audio =
      asked.get(editionId) ??
      ask(editionId).catch((error: unknown) => {
        if (isRefused(error)) return null;
        asked.delete(editionId);
        throw error;
      });
    asked.set(editionId, audio);
    return audio;
  };
}

/** The same by the times of this audio, and only with what the server knows. */
export function inTimesOf<T extends { locator: Locator; fraction: number }>(
  audio: Pick<AudioResponse, 'tracks' | 'durationMs'> | null | undefined,
  body: T,
): T {
  const { inFile, ...locator }: AudioPlace = body.locator;
  if (!inFile) return body;
  if (!audio?.durationMs) return { ...body, locator };
  const audioMs = msIn(audio.tracks, body.locator)!;
  // (Also at the same time: a later chapter can have another length now.)
  const fraction = Math.min(1, audioMs / audio.durationMs);
  return { ...body, locator: { ...locator, audioMs }, fraction };
}

/** Whether a time in one is the same place in the other. */
export const sameTracks = (a: Tracks, b: Tracks) =>
  a.length === b.length &&
  a.every((t, i) => t.fileId === b[i]!.fileId && t.durationMs === b[i]!.durationMs);
