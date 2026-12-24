#!/usr/bin/env bash
# ./gradlew in the current folder, up to three times when a download failed. Gradle keeps what it has done, so
# another try goes on from there. Anything else that goes wrong fails at once.
#   gradle.sh :app:assembleRelease --console=plain
set -uo pipefail
log="$(mktemp)"
trap 'rm -f "$log"' EXIT
# What Gradle, its wrapper and the Android plugin say when a server doesn't answer, or answers nonsense.
download='Could not (GET|HEAD|resolve|find|download)|was not found in any of the following sources'
download+='|Downloading from .* failed|Failed to install the following'
for try in 1 2 3; do
  ./gradlew "$@" 2>&1 | tee "$log"
  status=${PIPESTATUS[0]}
  [ "$status" != 0 ] || exit 0
  [ "$try" -lt 3 ] && grep -Eq "$download" "$log" || exit "$status"
  echo "==> A download failed. Trying again in $((try * ${GRADLE_RETRY_SECONDS:-15})) seconds."
  sleep $((try * ${GRADLE_RETRY_SECONDS:-15}))
done
