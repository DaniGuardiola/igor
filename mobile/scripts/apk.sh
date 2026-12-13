#!/bin/bash
# Builds build/igor-<version>.apk, for phones (arm64). Needs Node, JDK 17 and the Android SDK (JAVA_HOME, ANDROID_HOME).
#
#   IGOR_ANDROID_KEYSTORE       the key that signs it for release, alias "igor" ┐ without them Android's own test key
#   IGOR_ANDROID_KEY_PASSWORD   its password                                    ┘ signs it: only for trying
set -euo pipefail
cd "$(dirname "$0")/../.."
version=$(bun -p 'require("./package.json").version')
apk=$PWD/build/igor-$version.apk
export IGOR_RELEASE=1 EXPO_NO_TELEMETRY=1
PATH=${PATH#*/bun-node-*:} # `bun run` puts itself in Node's place (bunfig.toml); Expo needs the real one

bun install --cwd mobile --frozen-lockfile
(cd mobile && bunx expo prebuild --platform android --clean --no-install)
(cd mobile/android && ./gradlew :app:assembleRelease -PreactNativeArchitectures=arm64-v8a -Dorg.gradle.jvmargs="-Xmx4g -XX:MaxMetaspaceSize=1g")

mkdir -p build
unsigned=mobile/android/app/build/outputs/apk/release/app-release.apk
if [ -z "${IGOR_ANDROID_KEYSTORE:-}" ]; then
  cp "$unsigned" "$apk"
  echo "Built $apk, signed with Android's test key."
  exit
fi
# the newest: the build has just installed or used it
tools=$(find "$ANDROID_HOME/build-tools" -mindepth 1 -maxdepth 1 | sort -V | tail -1)
"$tools/apksigner" sign --ks "$IGOR_ANDROID_KEYSTORE" --ks-key-alias igor --ks-pass env:IGOR_ANDROID_KEY_PASSWORD --out "$apk" "$unsigned"
rm -f "$apk.idsig"
"$tools/apksigner" verify --print-certs "$apk"
echo "Built $apk."
