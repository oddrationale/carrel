#!/usr/bin/env bash
# Render the study nook from its full-bleed SVG. Requires librsvg and Node.
set -euo pipefail
cd "$(dirname "$0")/.."
mobile=assets/images
web=../web/public
source_svg=assets/study-nook.svg
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

# Keep the three paths unchanged across legacy, adaptive and web icons.
mark=$(sed -n '/<path /p' "$source_svg")
paper=$(sed -n 's/.*<rect .*fill="\(#[a-f0-9]*\)".*/\1/p' "$source_svg")
[[ $(grep -c '<path ' <<< "$mark") == 3 && -n "$paper" ]]
mono=$(sed 's/fill="#[a-f0-9]*"/fill="#000000"/g' <<< "$mark")
svg() {
  printf '<svg xmlns="http://www.w3.org/2000/svg" viewBox="%s">\n%s\n</svg>\n' "$1" "$2"
}
png() {
  rsvg-convert -w "$2" -h "$2" -o "$3" "$1"
}
png "$source_svg" 1024 "$mobile/icon.png"
# The visible 72 dp square occupies two thirds of the 108 dp adaptive canvas.
svg '-128 -128 768 768' "$mark" > "$tmp/foreground.svg"
svg '-128 -128 768 768' "$mono" > "$tmp/monochrome.svg"
svg '-128 -128 768 768' "  <rect x=\"-128\" y=\"-128\" width=\"768\" height=\"768\" fill=\"$paper\"/>" > "$tmp/background.svg"
for layer in foreground monochrome background; do
  png "$tmp/$layer.svg" 1024 "$mobile/adaptive-$layer.png"
done

svg '0 0 512 512' "  <rect width=\"512\" height=\"512\" rx=\"117\" fill=\"$paper\"/>
$mark" > "$tmp/rounded.svg"
svg '-32 -32 576 576' "  <rect x=\"-32\" y=\"-32\" width=\"576\" height=\"576\" fill=\"$paper\"/>
$mark" > "$web/icon-maskable.svg"
png "$tmp/rounded.svg" 1024 "$mobile/splash-icon.png"
png "$tmp/rounded.svg" 192 "$web/icon-192.png"
cp "$web/icon-192.png" "$mobile/favicon.png"
png "$tmp/rounded.svg" 512 "$web/icon-512.png"
png "$web/icon-maskable.svg" 512 "$web/icon-maskable-512.png"
png "$source_svg" 180 "$web/apple-touch-icon.png"

# Widen the seams slightly at tab sizes.
cp assets/study-nook-small.svg "$web/favicon.svg"

# ICO directory followed by lossless PNG frames.
for size in 16 32 48; do
  png "$web/favicon.svg" "$size" "$tmp/$size.png"
done
node --input-type=module - "$tmp" "$web/favicon.ico" <<'JS'
import { readFileSync, writeFileSync } from 'node:fs';
const [, , dir, output] = process.argv;
const sizes = [16, 32, 48];
const index = Buffer.alloc(6 + 16 * sizes.length);
index.writeUInt16LE(1, 2);
index.writeUInt16LE(sizes.length, 4);
let offset = index.length;
const frames = sizes.map((size, i) => {
  const frame = readFileSync(dir + '/' + size + '.png');
  const entry = 6 + i * 16;
  index[entry] = index[entry + 1] = size;
  index.writeUInt16LE(1, entry + 4);
  index.writeUInt16LE(32, entry + 6);
  index.writeUInt32LE(frame.length, entry + 8);
  index.writeUInt32LE(offset, entry + 12);
  offset += frame.length;
  return frame;
});
writeFileSync(output, Buffer.concat([index, ...frames]));
JS
