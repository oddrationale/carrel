#!/usr/bin/env bash
# Put the images that were pushed for each processor under one name, and tell its digest.
#   join-image.sh ghcr.io/oddrationale/carrel 0.4.0 sha256:<amd64> sha256:<arm64>
set -euo pipefail
image="$1" version="$2" amd64="$3" arm64="$4"
fail() { echo "::error::$*"; exit 1; }
for digest in "$amd64" "$arm64"; do
  [[ "$digest" =~ ^sha256:[0-9a-f]{64}$ ]] || fail "\"$digest\" is not a digest"
done

# A released image is never replaced.
if result="$(docker buildx imagetools inspect "$image:$version" 2>&1)"; then
  fail "$image:$version exists already. Release the next version instead."
fi
grep -Eqi 'not found|manifest unknown' <<<"$result" || fail "Cannot check the image tag"

docker buildx imagetools create -t "$image:$version" "$image@$amd64" "$image@$arm64"

# What is under the name now: one index with an image for each of the two, and nothing for anything else
# (BuildKit's notes on how they were built are listed as "unknown").
index="$(mktemp)"
docker buildx imagetools inspect --raw "$image:$version" >"$index"
platforms="$(jq -r '[.manifests[].platform | "\(.os)/\(.architecture)" | select(. != "unknown/unknown")] | sort | join(" ")' "$index")"
[ "$platforms" = "linux/amd64 linux/arm64" ] || fail "the image is for \"$platforms\""
digest="sha256:$(sha256sum <"$index" | cut -d' ' -f1)"
echo "$image:$version is $digest, for $platforms"
echo "digest=$digest" >>"${GITHUB_OUTPUT:-/dev/null}"
