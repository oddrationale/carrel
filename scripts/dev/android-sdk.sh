#!/usr/bin/env bash
# Installs the Android SDK packages the app build needs into $ANDROID_HOME (set by mise's android-sdk tool).
# In a release that is the SDK which GitHub's machines have, and only what is missing there is downloaded.
# Versions follow React Native's gradle/libs.versions.toml (build-tools 37.0.0, NDK 28.2.13676358); Expo compiles
# against 37.1 (it prints that when Gradle configures the project).
set -euo pipefail
: "${ANDROID_HOME:?ANDROID_HOME is not set; run this through mise (mise run setup:android)}"
export PATH="$PATH:$ANDROID_HOME/cmdline-tools/latest/bin" # where GitHub's machines have sdkmanager
PACKAGES=(
  "platform-tools"
  "platforms;android-37.1"
  "build-tools;37.0.0"
  "ndk;28.2.13676358"
  "cmake;3.22.1"
)
# The test emulator is part of the setup (kept between runs); WITH_EMULATOR=0 skips it.
IMG="system-images;android-35;google_apis;x86_64"
if [ "${WITH_EMULATOR:-1}" != 0 ]; then
  PACKAGES+=("emulator" "$IMG")
fi
yes | sdkmanager --licenses >/dev/null 2>&1 || true
sdkmanager --install "${PACKAGES[@]}" || { sleep 10; sdkmanager --install "${PACKAGES[@]}"; } # downloads fail at times
if [ "${WITH_EMULATOR:-1}" != 0 ] && ! avdmanager list avd -c 2>/dev/null | grep -qx carrel-test; then
  echo no | avdmanager create avd -n carrel-test -k "$IMG" -d pixel_7 >/dev/null
  echo "Created emulator carrel-test (start it with: mise run emulator)"
fi
echo "Android SDK ready at $ANDROID_HOME"
