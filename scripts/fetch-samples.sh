#!/bin/sh
# Download a public-domain sample library for Carrel.
#
#   scripts/fetch-samples.sh <dest>
#
#   <dest>/ebooks/        Standard Ebooks EPUBs (CC0, https://standardebooks.org)
#   <dest>/audiobooks/<Title>/   AI-narrated audiobooks (Project Gutenberg Open Audiobook Collection) from archive.org
#
# Idempotent and resumable: finished files are skipped, partial downloads resume.
# SAMPLES_SMALL=1 fetches only 3 EPUBs + the Alice audiobook (fast local tests).
# Moby-Dick is ebook-only: the collection has no Moby-Dick.
#
# Needs: curl, node (or python3) to read archive.org's JSON file lists, and ffmpeg to tag the MP3s.
# Inside the Carrel image:  docker compose exec server sh scripts/fetch-samples.sh /data/sources
set -eu

DEST="${1:-}"
if [ -z "$DEST" ]; then
  echo "usage: $0 <dest>" >&2
  exit 2
fi
SMALL="${SAMPLES_SMALL:-0}"
UA="carrel-sample-fetch/0.1 (+https://github.com/carrel)"

mkdir -p "$DEST/ebooks" "$DEST/audiobooks"

fetch() { # url out
  url="$1"; out="$2"
  if [ -s "$out" ]; then
    echo "  have  $(basename "$out")"
    return 0
  fi
  echo "  get   $(basename "$out")"
  tries=0
  until curl -fsSL --retry 5 --retry-delay 3 --connect-timeout 30 -A "$UA" -C - -o "$out.part" "$url"; do
    tries=$((tries + 1))
    if [ "$tries" -ge 3 ]; then
      echo "  FAILED $url" >&2
      return 1
    fi
    # a server that ignores ranges makes -C fail; start over
    rm -f "$out.part"
    sleep 2
  done
  mv "$out.part" "$out"
}

json_lines() { # file js-expression-printing-lines (python fallback handled per call)
  if command -v node >/dev/null 2>&1; then
    node -e "$2" "$1"
  else
    python3 -c "$3" "$1"
  fi
}

# ---------------------------------------------------------------- EPUBs
# Standard Ebooks serves a "Your download has started" page that redirects (meta refresh) to the
# file with a one-time download token, as a browser click does; follow that redirect.
standard_ebooks() { # path under /ebooks/, e.g. herman-melville/moby-dick
  path="$1"
  file="$(printf '%s' "$path" | tr '/' '_').epub"
  out="$DEST/ebooks/$file"
  if [ -s "$out" ]; then
    echo "  have  $file"
    return 0
  fi
  page="https://standardebooks.org/ebooks/$path/downloads/$file"
  token_path=$(curl -fsSL --retry 5 --connect-timeout 30 -A "$UA" "$page" \
    | sed -n 's/.*http-equiv="refresh" content="[0-9]*; *url=\([^"]*\)".*/\1/p' | head -n 1)
  if [ -z "$token_path" ]; then
    echo "  FAILED no download link on $page" >&2
    return 1
  fi
  fetch "https://standardebooks.org$token_path" "$out"
  # The token URL must give a real EPUB (a zip), not another HTML page.
  if [ "$(head -c 2 "$out")" != "PK" ]; then
    rm -f "$out"
    echo "  FAILED $file is not an EPUB" >&2
    return 1
  fi
}

echo "Standard Ebooks EPUBs -> $DEST/ebooks"
standard_ebooks lewis-carroll/alices-adventures-in-wonderland/john-tenniel
standard_ebooks jane-austen/pride-and-prejudice
standard_ebooks mary-shelley/frankenstein
if [ "$SMALL" != "1" ]; then
  standard_ebooks herman-melville/moby-dick
  standard_ebooks arthur-conan-doyle/the-adventures-of-sherlock-holmes
  standard_ebooks marcus-aurelius/meditations/george-long
fi

# ---------------------------------------------------------------- Audiobooks
# The Project Gutenberg Open Audiobook Collection (Microsoft neural voices, 2023), on archive.org as
# synapseml_gutenberg_* items: one MP3 per book. Licence: the Project Gutenberg licence.
gutenberg_ai() { # archive-item "Title" "Author"
  item="$1"; title="$2"; author="$3"
  dir="$DEST/audiobooks/$title"
  mkdir -p "$dir"
  echo "AI audiobook $item -> $dir"
  meta="$dir/.archive-metadata.json"
  [ -s "$meta" ] || curl -fsSL --retry 5 -A "$UA" -o "$meta" "https://archive.org/metadata/$item"
  mp3=$(json_lines "$meta" '
    const d = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"));
    const f = d.files.find(f => f.format === "VBR MP3");
    if (f) console.log(f.name);
  ' '
import json, sys
d = json.load(open(sys.argv[1]))
f = next((f for f in d["files"] if f.get("format") == "VBR MP3"), None)
if f: print(f["name"])
')
  if [ -z "$mp3" ]; then
    echo "  FAILED no MP3 in $item" >&2
    return 1
  fi
  out="$dir/$title.mp3"
  fetch "https://archive.org/download/$item/$(printf '%s' "$mp3" | sed 's/ /%20/g')" "$out"
  # These MP3s have no title/author tags; add them (stream copy, no re-encode) so Carrel can link
  # the audiobook to its ebook. Needs ffmpeg (mise provides it; the Carrel image has it).
  if command -v ffmpeg >/dev/null 2>&1 && [ ! -e "$dir/.tagged" ]; then
    ffmpeg -nostdin -loglevel error -y -i "$out" -map 0:a -c copy -id3v2_version 3 \
      -metadata title="$title" -metadata album="$title" -metadata artist="$author" -metadata album_artist="$author" \
      -metadata composer="Microsoft neural text-to-speech" -metadata genre="Audiobook" "$dir/.tagging.mp3" \
      && mv "$dir/.tagging.mp3" "$out" && touch "$dir/.tagged"
  elif ! command -v ffmpeg >/dev/null 2>&1; then
    echo "  note: ffmpeg not found, so $title has no tags and may not link to its ebook" >&2
  fi
  # Narrator and source for the importer (ID3 tags in these files are sparse).
  [ -s "$dir/README.txt" ] || printf 'Narrated with Microsoft neural text-to-speech for the Project Gutenberg Open Audiobook Collection.\nSource: https://archive.org/details/%s\n' "$item" > "$dir/README.txt"
}

gutenberg_ai synapseml_gutenberg_alice_s_adventures_in_wonderland_by_lewi "Alice's Adventures in Wonderland" "Lewis Carroll"
if [ "$SMALL" != "1" ]; then
  gutenberg_ai synapseml_gutenberg_pride_and_prejudice_by_jane_austen "Pride and Prejudice" "Jane Austen"
  gutenberg_ai synapseml_gutenberg_frankenstein_or_the_modern_prometheus_by "Frankenstein" "Mary Shelley"
fi

echo "Done. Samples are in $DEST"
