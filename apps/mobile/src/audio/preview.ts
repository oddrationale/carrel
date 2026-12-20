import { createAudioPlayer, type AudioPlayer } from 'expo-audio';

import { player } from './index';

/**
 * One-sentence voice previews (POST /ai/voices/preview returns MP3 bytes). The bytes are played from
 * a data: URI (Media3's DefaultDataSource reads those), in a separate short-lived player; the
 * audiobook pauses while a preview plays. Previews are cached for the app session: the server
 * caches them too, so a repeat costs nothing either way.
 */
const cache = new Map<string, string>();
let current: { player: AudioPlayer; sub: { remove(): void }; done: () => void } | null = null;

function blobToDataUri(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve((r.result as string).replace(/^data:[^;,]*/, 'data:audio/mpeg'));
    r.onerror = () => reject(new Error('Couldn’t read the preview.'));
    r.readAsDataURL(blob);
  });
}

export function stopPreview() {
  const c = current;
  current = null;
  if (!c) return;
  c.sub.remove();
  try {
    c.player.pause();
    c.player.remove();
  } catch {
    // already released
  }
  c.done();
}

/** Play a preview; `onEnd` runs when it finishes or is stopped. */
export async function playPreview(key: string, fetchAudio: () => Promise<Blob>, onEnd: () => void) {
  stopPreview();
  let uri = cache.get(key);
  if (!uri) {
    uri = await blobToDataUri(await fetchAudio());
    cache.set(key, uri);
  }
  if (player.getState().playing) player.pause();
  const p = createAudioPlayer({ uri }, { updateInterval: 250 });
  const sub = p.addListener('playbackStatusUpdate', (s) => {
    if (s.didJustFinish) stopPreview();
  });
  current = { player: p, sub, done: onEnd };
  p.play();
}
