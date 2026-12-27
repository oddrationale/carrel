/** How long an MP3 plays, by its own frames. */

const RATES = [44100, 48000, 32000];
/** kbit/s of Layer III, for MPEG 1 and for MPEG 2 and 2.5 */
const KBITS = [
  [32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320],
  [8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160],
] as const;

/** In seconds. null unless it is nothing but whole frames, from the first byte to the last: no tags, no other data. */
export function mp3Seconds(data: Uint8Array): number | null {
  let seconds = 0;
  let at = 0;
  while (at < data.length) {
    const [a, b, c] = [data[at]!, data[at + 1] ?? 0, data[at + 2] ?? 0];
    // 11 bits of sync, the version (1 is none), Layer III
    const version = (b >> 3) & 3;
    if (a !== 0xff || b >> 5 !== 7 || version === 1 || ((b >> 1) & 3) !== 1) return null;
    const first = version === 3;
    const kbits = KBITS[first ? 0 : 1][(c >> 4) - 1];
    const base = RATES[(c >> 2) & 3];
    if (!kbits || !base) return null;
    const rate = first ? base : version === 2 ? base / 2 : base / 4;
    at += Math.floor(((first ? 144_000 : 72_000) * kbits) / rate) + ((c >> 1) & 1);
    seconds += (first ? 1152 : 576) / rate;
  }
  return at === data.length && at > 0 ? seconds : null;
}
