#!/usr/bin/env bash
# Installs the Android SDK packages the app build needs into $ANDROID_HOME (set by mise's android-sdk tool).
# Versions follow React Native's gradle/libs.versions.toml (compileSdk 37, build-tools 37.0.0, NDK 27.1.12297006).
set -euo pipefail
: "${ANDROID_HOME:?ANDROID_HOME is not set; run this through mise (mise run setup:android)}"
PACKAGES=(
  "platform-tools"
  "platforms;android-37.0"
  "build-tools;37.0.0"
  "ndk;27.1.12297006"
  "cmake;3.22.1"
)
if [ "${WITH_EMULATOR:-}" = 1 ]; then
  PACKAGES+=("emulator" "system-images;android-35;google_apis;x86_64")
fi
yes | sdkmanager --licenses >/dev/null 2>&1 || true
sdkmanager --install "${PACKAGES[@]}"
echo "Android SDK ready at $ANDROID_HOME"
