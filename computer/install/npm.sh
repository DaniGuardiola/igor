#!/bin/bash
# Global npm packages from packages/npm.txt.
. /tmp/igor/lib.sh
mapfile -t pkgs < <(pkglist /tmp/igor/npm.txt)
npm install -g --no-fund --no-audit --prefix /usr/local "${pkgs[@]}"
want tsx tsx --version
want Version tsc --version
NODE_PATH=/usr/local/lib/node_modules node -e "require('docx'); require('pptxgenjs')"
rm -rf /tmp/igor /root/.npm /root/.cache
