#!/bin/bash
# sign.sh <apk> <signed apk>: signs igor's app for release.
#
#   IGOR_ANDROID_KEYSTORE       the key, alias "igor"
#   IGOR_ANDROID_KEY_PASSWORD   its password
set -euo pipefail
# the newest: the build has just installed or used it
tools=$(find "$ANDROID_HOME/build-tools" -mindepth 1 -maxdepth 1 | sort -V | tail -1)
"$tools/apksigner" sign --ks "$IGOR_ANDROID_KEYSTORE" --ks-key-alias igor --ks-pass env:IGOR_ANDROID_KEY_PASSWORD --out "$2" "$1"
rm -f "$2.idsig"
"$tools/apksigner" verify --print-certs "$2"
