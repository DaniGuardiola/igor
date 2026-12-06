#!/bin/bash
# Google Chrome stable (published for arm64 and amd64), checked against Google's package index.
# Falls back to Debian's Chromium if Google has no build for this architecture.
. /tmp/igor/lib.sh
cd "$(mktemp -d)"
INDEX="https://dl.google.com/linux/chrome/deb/dists/stable/main/binary-$(arch)/Packages"
if curl -fsSL --retry 4 -o Packages "$INDEX" && grep -q '^Package: google-chrome-stable$' Packages; then
  entry=$(awk '/^Package: google-chrome-stable$/{p=1} p&&/^$/{exit} p' Packages)
  file=$(sed -n 's/^Filename: //p' <<<"$entry")
  sum=$(sed -n 's/^SHA256: //p' <<<"$entry")
  fetch "https://dl.google.com/linux/chrome/deb/${file}" "$sum" chrome.deb
  apt-get update
  apt-get install -y --no-install-recommends ./chrome.deb
  ln -sf /usr/bin/google-chrome-stable /usr/local/lib/igor-browser
else
  echo "no Google Chrome for $(arch); installing Chromium" >&2
  apt-get update
  apt-get install -y --no-install-recommends chromium
  ln -sf /usr/bin/chromium /usr/local/lib/igor-browser
fi
want . /usr/local/lib/igor-browser --version
/usr/local/lib/igor-browser --version > /etc/igor-browser-version
apt-get clean
cd /; rm -rf /var/lib/apt/lists/* /tmp/igor /tmp/tmp.*
