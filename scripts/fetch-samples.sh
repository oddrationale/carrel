#!/bin/sh
# Download a public-domain sample library for Carrel.
#
#   scripts/fetch-samples.sh <dest>
#
#   <dest>/ebooks/        Standard Ebooks EPUBs (CC0, https://standardebooks.org)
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
