#!/usr/bin/env bash
# Expo Build and Expo Update for the Carrel Android app (EAS project @oddrationale/carrel).
#   eas.sh build [profile]    Build a signed APK on Expo's servers (profile: production, the default,
#                             or preview), wait for it and download it to dist-apk/carrel-<version>-eas.apk
#   eas.sh update <message>   Publish the current JS/assets as an over-the-air update to the
#                             production channel (CHANNEL=preview to target preview builds)
#
# Run them as `mise run apk:eas` and `mise run update -- "message"`; eas-cli comes from mise.toml.
# Auth: EXPO_TOKEN if set, else ~/.config/carrel/expo.token (chmod 600), else an `eas login` session.
# Signing: EAS signs with the remote Android keystore stored for org.carrel.app, which is the same key
# as ~/.config/carrel/carrel-release.keystore, so EAS and local (`mise run apk`) APKs update each other.
set -euo pipefail

APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ROOT_DIR="$(cd "$APP_DIR/../.." && pwd)"
CONFIG_DIR="${CARREL_CONFIG_DIR:-$HOME/.config/carrel}"
OUT_DIR="$ROOT_DIR/dist-apk"

log() { printf '\033[1;32m==>\033[0m %s\n' "$*" >&2; }
die() { printf '\033[1;31merror:\033[0m %s\n' "$*" >&2; exit 1; }

command -v eas >/dev/null 2>&1 || die "eas not found: run \`mise install\` (eas-cli is pinned in mise.toml)"
if [ -z "${EXPO_TOKEN:-}" ] && [ -r "$CONFIG_DIR/expo.token" ]; then
  EXPO_TOKEN="$(tr -d '[:space:]' <"$CONFIG_DIR/expo.token")"
  export EXPO_TOKEN
fi
cd "$APP_DIR"
eas whoami >/dev/null 2>&1 || die "not signed in to Expo: put a token in $CONFIG_DIR/expo.token or run \`eas login\`"
VERSION="$(node -p "require('./package.json').version")"

build_workspace_deps() {
  log "Building workspace dependencies"
  (cd "$ROOT_DIR" && pnpm --filter '@carrel/mobile^...' run build) >&2
}

# The cert of the release keystore in ~/.config/carrel, to check what EAS signed with (if we have it).
keystore_sha256() {
  local env="$CONFIG_DIR/keystore.env"
  [ -r "$env" ] && command -v keytool >/dev/null 2>&1 || return 0
  (
    set -a
    # shellcheck disable=SC1090
    . "$env"
    set +a
    keytool -exportcert -keystore "$CARREL_KEYSTORE" -alias "$CARREL_KEY_ALIAS" \
      -storepass "$CARREL_KEYSTORE_PASSWORD" 2>/dev/null | sha256sum | cut -d' ' -f1
  )
}

cmd_build() {
  local profile="${1:-production}"
  log "EAS build: Carrel $VERSION, profile $profile (free-plan builds can queue for a while)"
  local json
  json="$(eas build --platform android --profile "$profile" --non-interactive --wait --json)"
  local url id
  id="$(node -e 'const b=JSON.parse(require("fs").readFileSync(0,"utf8"));console.log((Array.isArray(b)?b[0]:b).id)' <<<"$json")"
  url="$(node -e 'const b=JSON.parse(require("fs").readFileSync(0,"utf8"));const x=Array.isArray(b)?b[0]:b;if(x.status!=="FINISHED")process.exit(1);console.log(x.artifacts.applicationArchiveUrl||x.artifacts.buildUrl)' <<<"$json")" ||
    die "build $id did not finish: https://expo.dev/accounts/oddrationale/projects/carrel/builds/$id"
  mkdir -p "$OUT_DIR"
  local dest="$OUT_DIR/carrel-$VERSION-eas.apk"
  [ "$profile" = production ] || dest="$OUT_DIR/carrel-$VERSION-$profile-eas.apk"
  log "Downloading build $id"
  curl -fsSL --retry 3 -o "$dest" "$url"

  if [ -n "${ANDROID_HOME:-}" ] && [ -d "$ANDROID_HOME/build-tools" ]; then
    local apksigner want got
    apksigner="$(ls -d "$ANDROID_HOME"/build-tools/*/ | sort -V | tail -1)apksigner"
    got="$("$apksigner" verify --print-certs "$dest" | sed -n 's/.*certificate SHA-256 digest: //p' | head -1)"
    want="$(keystore_sha256)"
    if [ -n "$want" ]; then
      [ "$got" = "$want" ] || die "$dest is signed with $got, not the Carrel release key ($want)"
      log "Signed with the Carrel release key ($got)"
    else
      log "Signing certificate SHA-256: $got"
    fi
  fi
  log "Build: https://expo.dev/accounts/oddrationale/projects/carrel/builds/$id"
  log "APK: $dest ($(du -h "$dest" | cut -f1))"
}

cmd_update() {
  local message="${1:-}"
  [ -n "$message" ] || die 'usage: mise run update -- "what changed"'
  local channel="${CHANNEL:-production}"
  build_workspace_deps
  log "Publishing an update to the $channel channel"
  eas update --platform android --channel "$channel" --environment "$channel" \
    --message "$message" --non-interactive
}

case "${1:-}" in
  build) shift; cmd_build "$@" ;;
  update) shift; cmd_update "$*" ;;
  *) die "usage: eas.sh build [profile] | eas.sh update <message>" ;;
esac
