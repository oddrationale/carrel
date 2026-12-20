#!/usr/bin/env bash
# Creates (once) and starts a headless test emulator "carrel-test". Needs KVM (/dev/kvm).
#   emulator.sh [--window]
set -euo pipefail
: "${ANDROID_HOME:?run through mise (mise run emulator)}"
IMG="system-images;android-35;google_apis;x86_64"
[ -d "$ANDROID_HOME/emulator" ] && [ -d "$ANDROID_HOME/system-images/android-35" ] || WITH_EMULATOR=1 "$(dirname "$0")/android-sdk.sh"
avdmanager list avd -c 2>/dev/null | grep -qx carrel-test || echo no | avdmanager create avd -n carrel-test -k "$IMG" -d pixel_7
FLAGS=(-avd carrel-test -no-audio -no-boot-anim -no-snapshot-save)
[ "${1:-}" = --window ] || FLAGS+=(-no-window -gpu swiftshader_indirect)
exec "$ANDROID_HOME/emulator/emulator" "${FLAGS[@]}"
