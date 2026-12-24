#!/usr/bin/env bash
# Builds a release-signed APK of the Carrel Android app, unattended:
#   expo prebuild (clean) -> ./gradlew :app:assembleRelease -> dist-apk/carrel-<version>.apk
# With `aab` as the argument it builds the app bundle for Google Play instead (:app:bundleRelease), from the
# same source and signed with the same key: dist-apk/carrel-<version>.aab
#
# Signing: the keystore lives OUTSIDE the repo at ~/.config/carrel/carrel-release.keystore with its
# password in ~/.config/carrel/keystore.env (chmod 600). Both are created on the first run if missing.
# Keep them backed up: Android only installs updates signed with the same key.
#
# Run it as `mise run apk` or `mise run aab`: mise provides ANDROID_HOME (android-sdk tool) and JAVA_HOME (java).
# Env overrides: ANDROID_HOME, JAVA_HOME,
# CARREL_CONFIG_DIR (default ~/.config/carrel), SKIP_PREBUILD=1 (reuse android/), SKIP_DEPS=1.
set -euo pipefail

FORMAT="${1:-apk}"
# Only the app's own task: without `:app:` every library would be packed up and checked for itself as well.
case "$FORMAT" in
  apk) GRADLE_TASK=:app:assembleRelease; OUTPUT="app/build/outputs/apk/release/app-release.apk" ;;
  aab) GRADLE_TASK=:app:bundleRelease; OUTPUT="app/build/outputs/bundle/release/app-release.aab" ;;
  *) echo "usage: build-apk.sh [apk|aab]" >&2; exit 1 ;;
esac

APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ROOT_DIR="$(cd "$APP_DIR/../.." && pwd)"
CONFIG_DIR="${CARREL_CONFIG_DIR:-$HOME/.config/carrel}"
KEYSTORE="$CONFIG_DIR/carrel-release.keystore"
ENV_FILE="$CONFIG_DIR/keystore.env"
OUT_DIR="$ROOT_DIR/dist-apk"

log() { printf '\033[1;32m==>\033[0m %s\n' "$*"; }
die() { printf '\033[1;31merror:\033[0m %s\n' "$*" >&2; exit 1; }

# --- Toolchain --------------------------------------------------------------------------------
[ -n "${ANDROID_HOME:-}" ] || die "ANDROID_HOME is not set: run this as \`mise run apk\` (after \`mise run setup\`)"
export ANDROID_HOME
export ANDROID_SDK_ROOT="$ANDROID_HOME"
if [ -z "${JAVA_HOME:-}" ]; then
  if command -v mise >/dev/null 2>&1 && JH="$(mise where java@temurin-21 2>/dev/null)"; then
    export JAVA_HOME="$JH"
  else
    die "Set JAVA_HOME to a JDK 21 (or install it with: mise install java@temurin-21)"
  fi
fi
export PATH="$JAVA_HOME/bin:$PATH"
[ -d "$ANDROID_HOME/platforms" ] || die "Android SDK packages missing in $ANDROID_HOME: run \`mise run setup:android\`"
java -version 2>&1 | head -1 | grep -q '"21' || die "JAVA_HOME must point to JDK 21 (got: $(java -version 2>&1 | head -1))"

# --- Release keystore (created once) ------------------------------------------------------------
if [ ! -f "$ENV_FILE" ]; then
  [ -f "$KEYSTORE" ] && die "$KEYSTORE exists but $ENV_FILE is missing; restore keystore.env rather than making a new key"
  log "Creating release keystore at $KEYSTORE (one time)"
  mkdir -p "$CONFIG_DIR" && chmod 700 "$CONFIG_DIR"
  PASS="$(openssl rand -base64 33 | tr -dc 'A-Za-z0-9' | head -c 32)"
  [ ${#PASS} -ge 24 ] || die "could not generate a password"
  keytool -genkeypair -v -storetype PKCS12 -keystore "$KEYSTORE" -alias carrel \
    -keyalg RSA -keysize 4096 -validity 10000 \
    -storepass "$PASS" -keypass "$PASS" \
    -dname "CN=Carrel, O=Carrel, C=US" >/dev/null 2>&1 || die "keytool failed"
  chmod 600 "$KEYSTORE"
  umask 077
  cat >"$ENV_FILE" <<EOF
# Carrel Android release signing. Keep this file and the keystore backed up and private.
CARREL_KEYSTORE=$KEYSTORE
CARREL_KEYSTORE_PASSWORD=$PASS
CARREL_KEY_ALIAS=carrel
CARREL_KEY_PASSWORD=$PASS
EOF
  chmod 600 "$ENV_FILE"
fi
set -a
# shellcheck disable=SC1090
. "$ENV_FILE"
set +a
[ -f "$CARREL_KEYSTORE" ] || die "keystore $CARREL_KEYSTORE not found (see $ENV_FILE)"

VERSION="$(node -p "require('$APP_DIR/package.json').version")"
log "Building Carrel $VERSION ($FORMAT)"

# --- Workspace packages the app imports (dist/ must exist) ----------------------------------------
if [ "${SKIP_DEPS:-}" != 1 ]; then
  log "Building workspace dependencies"
  if ! (cd "$ROOT_DIR" && pnpm --filter '@carrel/mobile^...' run build); then
    [ -f "$ROOT_DIR/packages/client/dist/index.js" ] || die "workspace dependency build failed"
    printf 'warning: dependency build failed; using the existing dist/ output\n' >&2
  fi
fi

# --- Native project ---------------------------------------------------------------------------
cd "$APP_DIR"
if [ "${SKIP_PREBUILD:-}" != 1 ] || [ ! -d android ]; then
  log "expo prebuild --clean"
  CI=1 EXPO_NO_GIT_STATUS=1 npx expo prebuild --platform android --clean --no-install
fi
grep -q '@carrel-release-signing' android/app/build.gradle || die "release signing was not injected (plugins/with-carrel-android.js)"

log "gradle $GRADLE_TASK"
cd android
CI=1 NODE_ENV=production "$APP_DIR/scripts/gradle.sh" "$GRADLE_TASK" --console=plain -Dorg.gradle.jvmargs="-Xmx4g -XX:MaxMetaspaceSize=1g"

[ -f "$OUTPUT" ] || die "no $FORMAT at android/$OUTPUT"

# --- Verify + publish -------------------------------------------------------------------------
if [ "$FORMAT" = apk ]; then
  APKSIGNER="$(ls -d "$ANDROID_HOME"/build-tools/*/ | sort -V | tail -1)apksigner"
  CERTS="$("$APKSIGNER" verify --print-certs "$OUTPUT")"
else
  CERTS="$(keytool -printcert -jarfile "$OUTPUT")"
fi
grep -q 'CN=Carrel' <<<"$CERTS" || die "the $FORMAT is not signed with the Carrel release key"

mkdir -p "$OUT_DIR"
DEST="$OUT_DIR/carrel-$VERSION.$FORMAT"
cp "$OUTPUT" "$DEST"
log "${FORMAT^^}: $DEST ($(du -h "$DEST" | cut -f1))"
