#!/bin/bash
# Signs and notarizes build/igor.app and puts what people download in build/release/:
#   igor-<version>-arm64.dmg   igor.dmg (the same, for a link that never changes)   SHA256SUMS
#
#   scripts/app/release-package.sh            with the Apple settings below (the release workflow)
#   scripts/app/release-package.sh --ad-hoc   the same steps without Apple: to try them, and for pull requests
#
# The signing material only ever exists in a temporary folder and keychain, gone when this ends.
set -euo pipefail
cd "$(dirname "$0")/../.."

app=build/igor.app
out=build/release
ad_hoc=false
[[ ${1:-} == --ad-hoc ]] && ad_hoc=true
[[ -d $app ]] || { echo "There is no $app. Run scripts/app/build-app.sh first." >&2; exit 1; }
if [[ $ad_hoc == false ]]; then
  for name in APPLE_CERTIFICATE APPLE_CERTIFICATE_PASSWORD APPLE_SIGNING_IDENTITY APPLE_TEAM_ID APPLE_API_KEY_ID APPLE_API_ISSUER APPLE_API_KEY; do
    [[ -n ${!name:-} ]] || { echo "$name is not set. See docs/releasing.md." >&2; exit 1; }
  done
fi
rm -rf "$out" && mkdir -p "$out"

temporary=$(mktemp -d) # only this user can look inside
keychain=$temporary/release.keychain-db
previous_keychains=()
cleanup() {
  if [[ ${#previous_keychains[@]} -gt 0 ]]; then security list-keychains -d user -s "${previous_keychains[@]}"; fi
  if [[ -e $keychain ]]; then security delete-keychain "$keychain"; fi
  rm -rf "$temporary"
}
trap cleanup EXIT

identity=-
if [[ $ad_hoc == false ]]; then
  base64 --decode <<<"$APPLE_CERTIFICATE" > "$temporary/certificate.p12"
  printf '%s\n' "$APPLE_API_KEY" > "$temporary/AuthKey.p8"
  password=$(openssl rand -hex 32)
  security create-keychain -p "$password" "$keychain"
  security set-keychain-settings -lut 21600 "$keychain"
  security unlock-keychain -p "$password" "$keychain"
  security import "$temporary/certificate.p12" -k "$keychain" -P "$APPLE_CERTIFICATE_PASSWORD" -T /usr/bin/codesign >/dev/null
  security set-key-partition-list -S apple-tool:,apple:,codesign: -s -k "$password" "$keychain" >/dev/null
  # codesign only builds the certificate's chain from keychains on the search list
  while read -r line; do
    line=${line#*\"}
    previous_keychains+=("${line%\"*}")
  done < <(security list-keychains -d user)
  security list-keychains -d user -s "$keychain" ${previous_keychains[@]+"${previous_keychains[@]}"}
  # By fingerprint, not by name: codesign can misread names with accents.
  identity=$(security find-identity -v -p codesigning "$keychain" | grep -F "\"$APPLE_SIGNING_IDENTITY\"" | awk '{print $2}') || true
  if [[ ! $identity =~ ^[0-9A-F]{40}$ || $APPLE_SIGNING_IDENTITY != "Developer ID Application: "*"($APPLE_TEAM_ID)" ]]; then
    echo 'APPLE_CERTIFICATE must hold one valid certificate called APPLE_SIGNING_IDENTITY, "Developer ID Application: Name (APPLE_TEAM_ID)".' >&2
    exit 1
  fi
fi

# notarize <file to send> <name for Apple's answer>. The answers hold no secrets; the workflow keeps them.
notarize() {
  if [[ $ad_hoc == true ]]; then return; fi
  local answer=build/notarization/$2.json status id
  local auth=(--key "$temporary/AuthKey.p8" --key-id "$APPLE_API_KEY_ID" --issuer "$APPLE_API_ISSUER")
  mkdir -p build/notarization
  echo "Sending $2 to Apple…"
  xcrun notarytool submit "$1" "${auth[@]}" --wait --timeout 45m --output-format json > "$answer" || true
  status=$(plutil -extract status raw -o - "$answer" 2>/dev/null) || status='no answer'
  if [[ $status == Accepted ]]; then return; fi
  echo "Apple didn't notarize $2: $status" >&2
  cat "$answer" >&2
  if id=$(plutil -extract id raw -o - "$answer" 2>/dev/null); then
    xcrun notarytool log "$id" "${auth[@]}" >&2 || true
  fi
  return 1
}

# Apple's ticket service drops connections now and then; both steps are safe to repeat.
staple() {
  if [[ $ad_hoc == true ]]; then return; fi
  local attempt
  for attempt in 1 2 3 4 5; do
    if xcrun stapler staple -q "$1" && xcrun stapler validate -q "$1"; then return; fi
    echo "Stapling $1 failed (attempt $attempt)." >&2
    sleep $((attempt * 10))
  done
  return 1
}

version=$(/usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' "$app/Contents/Info.plist")
dmg=$out/igor-$version-arm64.dmg

# The app is stapled as well as the DMG: once it's dragged out, it must open without the internet.
node scripts/app/sign.ts "$app" "$identity"
ditto -c -k --keepParent "$app" "$temporary/igor.zip"
notarize "$temporary/igor.zip" app
staple "$app"

scripts/app/make-dmg.sh "$app" "$dmg"
if [[ $ad_hoc == false ]]; then
  codesign --sign "$identity" --timestamp "$dmg"
  notarize "$dmg" dmg
  staple "$dmg"
  # what Gatekeeper will say on someone else's Mac
  spctl --assess --type execute "$app"
  spctl --assess --type open --context context:primary-signature "$dmg"
fi

cp "$dmg" "$out/igor.dmg"
(cd "$out" && shasum -a 256 ./*.dmg | sed 's# \./# #' > SHA256SUMS && shasum -a 256 -c SHA256SUMS)
