#!/bin/bash
# Sparkle (updates for the Mac app) into .deps/sparkle.
set -euo pipefail
cd "$(dirname "$0")/../.."
version=2.10.0
sha256=c2bf58aa8387266ac179357b1415d6f2635f044da8be41042af32425dae6da0c
[ "$(cat .deps/sparkle/.version 2>/dev/null)" = "$version" ] && exit 0
archive=$(mktemp -t igor-sparkle)
trap 'rm -f "$archive"' EXIT
curl -fsSL "https://github.com/sparkle-project/Sparkle/releases/download/$version/Sparkle-$version.tar.xz" -o "$archive"
echo "$sha256  $archive" | shasum -a 256 -c - >/dev/null
rm -rf .deps/sparkle
mkdir -p .deps/sparkle
tar -xf "$archive" -C .deps/sparkle
echo "$version" > .deps/sparkle/.version
