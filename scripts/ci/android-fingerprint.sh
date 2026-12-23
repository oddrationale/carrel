#!/usr/bin/env bash
# Compare the Android app's fingerprint (its over-the-air runtime version) with another commit's.
#   android-fingerprint.sh HEAD^1
# Checks that commit out for a moment, so it wants a clean working tree. FAIL_ON_CHANGE=1 fails on a change.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/../.."
base="$(git rev-parse --verify "$1^{commit}")"
head="$(git rev-parse HEAD)"
[ -z "$(git status --porcelain --untracked-files=no)" ] || { echo "error: uncommitted changes" >&2; exit 1; }
tmp="$(mktemp -d)"

fingerprint() {
  pnpm install --frozen-lockfile >&2
  (cd apps/mobile && node node_modules/expo-updates/bin/cli.js runtimeversion:resolve --platform android) >"$tmp/$1.json"
  node -e '
    const { runtimeVersion } = JSON.parse(require("node:fs").readFileSync(process.argv[1], "utf8"));
    if (!/^[0-9a-f]{40}$/.test(runtimeVersion)) throw new Error("no fingerprint");
    console.log(runtimeVersion)' "$tmp/$1.json"
}

# On a branch, go back to the branch.
back="$(git symbolic-ref --quiet --short HEAD || echo "$head")"
trap 'git checkout --quiet "$back"; rm -rf "$tmp"' EXIT

after="$(fingerprint after)"
git checkout --quiet --detach "$base"
before="$(fingerprint before)"

echo "main:        $before"
echo "this change: $after"
if [ "$before" = "$after" ]; then
  echo "The Android fingerprint is the same: installed apps keep getting over-the-air updates."
  exit 0
fi
node -e '
  const read = (f) => new Map(JSON.parse(require("node:fs").readFileSync(f, "utf8")).fingerprintSources
    .map((s) => [(s.filePath ?? s.id).replace(/^.*node_modules\//, ""), s.hash]));
  const [before, after] = process.argv.slice(1).map(read);
  for (const k of new Set([...before.keys(), ...after.keys()]))
    if (before.get(k) !== after.get(k)) console.log("  changed: " + k);' "$tmp/before.json" "$tmp/after.json"
message="This changes the Android app's fingerprint: installed apps get no over-the-air updates until there is a new APK."
if [ "${FAIL_ON_CHANGE:-0}" = 1 ]; then echo "::error::$message"; exit 1; fi
echo "::warning::$message"
