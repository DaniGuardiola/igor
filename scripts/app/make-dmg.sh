#!/bin/bash
# Makes build/igor-<version>-arm64.dmg from build/igor.app: a window with igor, an arrow and the
# Applications folder.
#
#   scripts/app/make-dmg.sh [igor.app] [output.dmg]
#
# The window's look is written straight into the disk image (dmgbuild), not arranged by scripting the
# Finder, so it works without a screen and never opens a window here.
set -euo pipefail
cd "$(dirname "$0")/../.."

app=${1:-build/igor.app}
[[ -d $app ]] || { echo "There is no $app. Run scripts/app/build-app.sh first." >&2; exit 1; }
version=$(/usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' "$app/Contents/Info.plist")
dmg=${2:-build/igor-$version-arm64.dmg}

# Pinned, and the last versions that run on macOS's own Python (3.9), so nothing else is needed.
deps=.deps/dmgbuild-1.6.5
if [[ ! -d $deps ]]; then
  fetching=$deps.fetching
  rm -rf "$fetching" && mkdir -p "$fetching"
  while read -r sha url; do
    curl -fsSL --retry 3 "$url" -o "$fetching/wheel.zip"
    echo "$sha  $fetching/wheel.zip" | shasum -a 256 -c - >/dev/null
    unzip -q "$fetching/wheel.zip" -d "$fetching"
    rm "$fetching/wheel.zip"
  done <<'WHEELS'
e19ab8c5e8238e6455d9ccb9175817be7fd62b9cdd1eef20f63dd88e0ec469ab https://files.pythonhosted.org/packages/48/4a/b16f1081f69592c6dba92baa4d3ca7a5685091a0f840f4b5e01be41aaf84/dmgbuild-1.6.5-py3-none-any.whl
fbacbb0bd5193ab3e66e5a47fff63619f15e374ffbec8ae29744251a6c8f05b5 https://files.pythonhosted.org/packages/47/bf/b1c10362a0d670ee8ae086d92c3ab795fca2a927e4ff25e7cd15224d3863/ds_store-1.3.1-py3-none-any.whl
504ab8ac546f35bbd75ad014d6ad977c426660aa721f2cd3acf3dc2f664141bd https://files.pythonhosted.org/packages/39/a1/4136777ed6a56df83e7c748ad28892f0672cbbcdc3b3d15a57df6ba72443/mac_alias-2.2.2-py3-none-any.whl
WHEELS
  mv "$fetching" "$deps"
fi

mkdir -p "$(dirname "$dmg")"
rm -f "$dmg"
PYTHONPATH="$deps" PYTHONDONTWRITEBYTECODE=1 /usr/bin/python3 -m dmgbuild \
  --settings packaging/dmg/settings.py -D app="$app" igor "$dmg" >/dev/null

# Open it like a Mac would, without showing it: is the app in there whole?
mount=$(mktemp -d)
hdiutil attach "$dmg" -nobrowse -readonly -quiet -mountpoint "$mount"
trap 'hdiutil detach "$mount" -quiet -force; rmdir "$mount"' EXIT
codesign --verify --deep --strict "$mount/igor.app"
[[ $(readlink "$mount/Applications") == /Applications && -f $mount/.DS_Store && -f $mount/.background.tiff ]]
echo "Made $dmg"
