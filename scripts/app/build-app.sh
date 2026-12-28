#!/bin/bash
# Builds build/igor.app: the Swift app (macos/) around the bundled server that build-server made in
# build/igor. Needs Xcode (the icon's compiler isn't in the command line tools).
#
#   IGOR_SIGN_IDENTITY       sign for release with this identity (default: ad hoc, for this Mac only)
#   IGOR_UPDATE_FEED         https address of the Sparkle feed ┐ both, or the app has no updates
#   IGOR_UPDATE_PUBLIC_KEY   the feed's EdDSA public key       ┘
#   IGOR_SERVER_DIR          another folder of the same layout as build/igor
#   IGOR_TEST_HOME           a test build: always uses this folder as igor's home (and "user" in it as the
#                            person's, for login items), is its own app to macOS (boo.igor.app.test), and never
#                            touches /Applications
set -euo pipefail
cd "$(dirname "$0")/../.."
server=${IGOR_SERVER_DIR:-build/igor}
[ -f "$server/version.json" ] && [ -x "$server/bin/bun" ] && [ -f "$server/server/main.mjs" ] || { echo "There's no bundled server in $server. Build it first (bun app:server)." >&2; exit 1; }
bash scripts/app/fetch-sparkle.sh

app=build/igor.app
rm -rf "$app"
mkdir -p "$app/Contents/MacOS" "$app/Contents/Resources" "$app/Contents/Frameworks" build/swift

swiftc -target arm64-apple-macosx13.5 -swift-version 5 -O -module-name igor -module-cache-path build/swift \
  macos/*.swift -o "$app/Contents/MacOS/igor" \
  -F .deps/sparkle -framework Sparkle -Xlinker -rpath -Xlinker @executable_path/../Frameworks

ditto "$server" "$app/Contents/Resources/igor"
ditto .deps/sparkle/Sparkle.framework "$app/Contents/Frameworks/Sparkle.framework"
# only sandboxed apps need its XPC services, only developers its headers
(cd "$app/Contents/Frameworks/Sparkle.framework" && rm -rf XPCServices Headers PrivateHeaders Modules Versions/B/{XPCServices,Headers,PrivateHeaders,Modules})
cp .deps/sparkle/LICENSE "$app/Contents/Resources/Sparkle-LICENSE.txt"

# whole paths: its helper, which stays running, may have another folder as its own
xcrun actool "$PWD/macos/AppIcon.icon" --compile "$PWD/$app/Contents/Resources" --app-icon AppIcon --platform macosx \
  --minimum-deployment-target 13.5 --output-partial-info-plist "$PWD/build/swift/icon.plist" --errors --warnings >/dev/null

python3 - "$app" "$server/version.json" <<'PLIST'
import json, os, plistlib, sys
app, version = sys.argv[1], json.load(open(sys.argv[2]))
info = dict(
    CFBundlePackageType='APPL', CFBundleInfoDictionaryVersion='6.0', CFBundleDevelopmentRegion='en',
    CFBundleExecutable='igor', CFBundleName='igor', CFBundleIdentifier='boo.igor.app', CFBundleIconFile='AppIcon', CFBundleIconName='AppIcon',
    CFBundleShortVersionString=version['version'], CFBundleVersion=str(version['build']),
    LSMinimumSystemVersion='13.5', LSApplicationCategoryType='public.app-category.productivity',
    # starts without a Dock icon, which comes and goes with the window
    LSUIElement=True, NSHighResolutionCapable=True, NSPrincipalClass='NSApplication',
    NSAppTransportSecurity=dict(NSAllowsLocalNetworking=True),
    NSMicrophoneUsageDescription='igor listens only while you record a voice note or are in a call with an assistant.',
    NSLocalNetworkUsageDescription='Some plugins talk to programs and devices on your network, and the igor you connect to may be there.',
    NSHumanReadableCopyright='MIT license. Free and open source.',
)
feed, key, home = (os.environ.get(n, '') for n in ('IGOR_UPDATE_FEED', 'IGOR_UPDATE_PUBLIC_KEY', 'IGOR_TEST_HOME'))
if bool(feed) != bool(key): raise SystemExit('Set both IGOR_UPDATE_FEED and IGOR_UPDATE_PUBLIC_KEY, or neither.')
if feed:
    if not feed.startswith('https://') and not home: raise SystemExit('The update feed must be https.')
    # updates come and go by themselves; the feed, its notes and the download must all be signed
    info.update(SUFeedURL=feed, SUPublicEDKey=key, SUEnableAutomaticChecks=True, SUAutomaticallyUpdate=True,
        SURequireSignedFeed=True, SUVerifyUpdateBeforeExtraction=True, SUEnableSystemProfiling=False, SUEnableJavaScript=False)
if home: info.update(CFBundleIdentifier='boo.igor.app.test', IgorHome=home)
with open(app + '/Contents/Info.plist', 'wb') as f: plistlib.dump(info, f)
PLIST

bun scripts/app/sign.ts "$app" ${IGOR_SIGN_IDENTITY:+"$IGOR_SIGN_IDENTITY"}
echo "Built $app"
