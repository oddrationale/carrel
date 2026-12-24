#!/usr/bin/env bash
# Check that a built APK takes the over-the-air updates published from this checkout: `eas update` offers an
# update to apps with the same fingerprint on the same channel. Writes what it found to android.json beside it.
#   look-into-apk.sh dist-apk/carrel-0.4.0.apk
set -euo pipefail
apk="$(realpath "$1")"
cd "$(dirname "${BASH_SOURCE[0]}")/../../apps/mobile"
aapt2="$(ls -d "${ANDROID_HOME:-$(mise where android-sdk)}"/build-tools/*/ | sort -V | tail -1)aapt2"
inside="$(unzip -p "$apk" assets/fingerprint)"
here="$(node node_modules/expo-updates/bin/cli.js runtimeversion:resolve --platform android |
  node -p 'JSON.parse(require("node:fs").readFileSync(0, "utf8")).runtimeVersion')"
manifest="$("$aapt2" dump xmltree --file AndroidManifest.xml "$apk")"
code="$(sed -n 's/.*:versionCode([^)]*)=\([0-9]*\).*/\1/p' <<<"$manifest" | head -1)"
fail() { echo "error: $*" >&2; exit 1; }
[ "$inside" = "$here" ] || fail "the APK has the fingerprint $inside, updates from here are for $here"
grep -q '"expo-channel-name":"production"' <<<"$manifest" || fail "the APK doesn't follow the production channel"
[ -n "$code" ] || fail "the APK has no version code"
node -e '
  const [file, runtimeVersion, versionCode] = process.argv.slice(1);
  const { version } = require("./package.json");
  require("node:fs").writeFileSync(file, JSON.stringify({ version, runtimeVersion, versionCode: Number(versionCode) }) + "\n");
' "$(dirname "$apk")/android.json" "$inside" "$code"
echo "Fingerprint $inside, channel production, version code $code"
