#!/bin/sh
# Download a public-domain sample library for Carrel.
#
#   scripts/fetch-samples.sh <dest>
#
#   <dest>/ebooks/        Project Gutenberg EPUBs
#   <dest>/audiobooks/<Title>/   LibriVox MP3 folders (64 kbps) from archive.org
#
# Idempotent and resumable: finished files are skipped, partial downloads resume.
# SAMPLES_SMALL=1 fetches only 3 EPUBs + the Alice audiobook (fast local tests).
#
# Needs: curl, and node (or python3) to read archive.org's JSON file lists.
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
gutenberg() { # id slug
  fetch "https://www.gutenberg.org/ebooks/$1.epub3.images" "$DEST/ebooks/pg$1-$2.epub"
}

echo "Gutenberg EPUBs -> $DEST/ebooks"
gutenberg 11 alices-adventures-in-wonderland
gutenberg 1342 pride-and-prejudice
gutenberg 84 frankenstein
if [ "$SMALL" != "1" ]; then
  gutenberg 2701 moby-dick
  gutenberg 1661 the-adventures-of-sherlock-holmes
  gutenberg 2680 meditations
fi

# ---------------------------------------------------------------- LibriVox
librivox() { # archive-item "Folder Title"
  item="$1"; title="$2"
  dir="$DEST/audiobooks/$title"
  mkdir -p "$dir"
  echo "LibriVox $item -> $dir"
  meta="$dir/.archive-metadata.json"
  [ -s "$meta" ] || curl -fsSL --retry 5 -A "$UA" -o "$meta" "https://archive.org/metadata/$item"
  list="$dir/.files.txt"
  json_lines "$meta" '
    const d = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"));
    const mp3 = d.files.filter(f => f.format === "64Kbps MP3").map(f => f.name);
    const imgs = d.files.filter(f => /\.(jpe?g|png)$/i.test(f.name) && !/thumb|spectrogram|^__/i.test(f.name) && f.source === "original");
    const cover = imgs.find(f => /\.jpe?g$/i.test(f.name)) || imgs[0];
    for (const n of mp3) console.log(n);
    if (cover) console.log(cover.name);
  ' '
import json, sys, re
d = json.load(open(sys.argv[1]))
for f in d["files"]:
    if f.get("format") == "64Kbps MP3": print(f["name"])
imgs = [f for f in d["files"] if re.search(r"\.(jpe?g|png)$", f["name"], re.I) and not re.search(r"thumb|spectrogram|^__", f["name"], re.I) and f.get("source") == "original"]
jp = [f for f in imgs if re.search(r"\.jpe?g$", f["name"], re.I)]
c = (jp or imgs or [None])[0]
if c: print(c["name"])
' > "$list"
  while IFS= read -r name; do
    [ -n "$name" ] || continue
    case "$name" in
      *.jpg|*.jpeg|*.JPG|*.png) out="$dir/cover.${name##*.}" ;;
      *) out="$dir/$name" ;;
    esac
    enc=$(printf '%s' "$name" | sed 's/ /%20/g')
    fetch "https://archive.org/download/$item/$enc" "$out"
  done < "$list"
}

librivox alice_in_wonderland_librivox "Alice's Adventures in Wonderland"
if [ "$SMALL" != "1" ]; then
  librivox moby_dick_librivox "Moby-Dick"
fi

echo "Done. Samples are in $DEST"
