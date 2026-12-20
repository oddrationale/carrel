#!/usr/bin/env bash
# Renders the app icon, adaptive icon layers and splash image from the Carrel mark
# (wiki: design/ds/components/bundle.js `Logo`: a rounded C "nook" holding a 2:3 cover slab, 48-unit grid).
# Requires rsvg-convert (librsvg). Output PNGs are committed; re-run only if the mark changes.
set -euo pipefail
cd "$(dirname "$0")/.."
OUT=assets/images
GREEN='#1d6b57'
C='M35 12H20a7 7 0 0 0-7 7v10a7 7 0 0 0 7 7h15'
mark() { # $1 = colour of the C, $2 = colour of the slab
  echo "<path d=\"$C\" fill=\"none\" stroke=\"$1\" stroke-width=\"4\" stroke-linecap=\"round\" stroke-linejoin=\"round\"/><rect x=\"21\" y=\"18\" width=\"8\" height=\"12\" rx=\"1.5\" fill=\"$2\"/>"
}
TMP=$(mktemp -d); trap 'rm -rf "$TMP"' EXIT

# Legacy/full icon: green tile, full bleed (launchers apply their own mask).
echo "<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 48 48'><rect width='48' height='48' fill='$GREEN'/>$(mark '#ffffff' '#ffffff')</svg>" > "$TMP/icon.svg"
# Adaptive foreground: 108dp canvas, mark ~40dp wide, centred (inside the 66dp safe zone).
echo "<svg xmlns='http://www.w3.org/2000/svg' viewBox='-11 -11 70 70'>$(mark '#ffffff' '#ffffff')</svg>" > "$TMP/fg.svg"
echo "<svg xmlns='http://www.w3.org/2000/svg' viewBox='-11 -11 70 70'>$(mark '#000000' '#000000')</svg>" > "$TMP/mono.svg"
echo "<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 48 48'><rect width='48' height='48' fill='$GREEN'/></svg>" > "$TMP/bg.svg"
# Splash: the rounded green tile (Logo variant="icon").
echo "<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 48 48'><rect width='48' height='48' rx='11' fill='$GREEN'/>$(mark '#ffffff' '#ffffff')</svg>" > "$TMP/splash.svg"
# In-app logo (mark only, theme-coloured at runtime via react-native-svg; this PNG is for the wiki and web).
echo "<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 48 48'><rect width='48' height='48' rx='11' fill='$GREEN'/>$(mark '#ffffff' '#ffffff')</svg>" > "$TMP/favicon.svg"

rsvg-convert -w 1024 -h 1024 "$TMP/icon.svg" -o $OUT/icon.png
rsvg-convert -w 1024 -h 1024 "$TMP/fg.svg" -o $OUT/adaptive-foreground.png
rsvg-convert -w 1024 -h 1024 "$TMP/mono.svg" -o $OUT/adaptive-monochrome.png
rsvg-convert -w 1024 -h 1024 "$TMP/bg.svg" -o $OUT/adaptive-background.png
rsvg-convert -w 1024 -h 1024 "$TMP/splash.svg" -o $OUT/splash-icon.png
rsvg-convert -w 192 -h 192 "$TMP/favicon.svg" -o $OUT/favicon.png
echo "icons written to $OUT"
