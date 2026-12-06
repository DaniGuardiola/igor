#!/bin/bash
# Pinned runtimes and release binaries: Node, pnpm, agent-browser, bun, uv, gh, yq, typst, pandoc.
# Versions and checksums come from versions.lock (tools.lock is its slice for this layer).
. /tmp/igor/lib.sh
. /tmp/igor/tools.lock
cd "$(mktemp -d)"

# Node.js: official tarball into /usr/local (Debian's is too old for current CLIs)
NODE_ARCH=$(pick arm64 x64)
fetch "https://nodejs.org/dist/v${NODE_VERSION}/node-v${NODE_VERSION}-linux-${NODE_ARCH}.tar.xz" \
  "$(pick "$NODE_SHA256_ARM64" "$NODE_SHA256_AMD64")" node.tar.xz
tar -xJf node.tar.xz -C /usr/local --strip-components=1 --no-same-owner \
  --exclude='*/CHANGELOG.md' --exclude='*/README.md' --exclude='*/LICENSE' --exclude='*/share/doc' --exclude='*/include'
want "v${NODE_VERSION}" node --version

# GitHub CLI
fetch "https://github.com/cli/cli/releases/download/v${GH_VERSION}/gh_${GH_VERSION}_linux_$(arch).tar.gz" \
  "$(pick "$GH_SHA256_ARM64" "$GH_SHA256_AMD64")" gh.tar.gz
tar -xzf gh.tar.gz --strip-components=2 -C /usr/local/bin --no-same-owner "gh_${GH_VERSION}_linux_$(arch)/bin/gh"
want "gh version ${GH_VERSION}" gh --version

# yq (mikefarah)
fetch "https://github.com/mikefarah/yq/releases/download/v${YQ_VERSION}/yq_linux_$(arch)" \
  "$(pick "$YQ_SHA256_ARM64" "$YQ_SHA256_AMD64")" /usr/local/bin/yq
chmod 755 /usr/local/bin/yq
want "v${YQ_VERSION}" yq --version

# uv / uvx
UV_TRIPLE="$(pick aarch64 x86_64)-unknown-linux-gnu"
fetch "https://github.com/astral-sh/uv/releases/download/${UV_VERSION}/uv-${UV_TRIPLE}.tar.gz" \
  "$(pick "$UV_SHA256_ARM64" "$UV_SHA256_AMD64")" uv.tar.gz
tar -xzf uv.tar.gz --strip-components=1 -C /usr/local/bin --no-same-owner "uv-${UV_TRIPLE}/uv" "uv-${UV_TRIPLE}/uvx"
want "uv ${UV_VERSION}" uv --version
want "uvx ${UV_VERSION}" uvx --version

# typst (PDFs without TeX; also pandoc's --pdf-engine=typst)
TYPST_TRIPLE="$(pick aarch64 x86_64)-unknown-linux-musl"
fetch "https://github.com/typst/typst/releases/download/v${TYPST_VERSION}/typst-${TYPST_TRIPLE}.tar.xz" \
  "$(pick "$TYPST_SHA256_ARM64" "$TYPST_SHA256_AMD64")" typst.tar.xz
tar -xJf typst.tar.xz --strip-components=1 -C /usr/local/bin --no-same-owner "typst-${TYPST_TRIPLE}/typst"
want "typst ${TYPST_VERSION}" typst --version

# pandoc (static build)
fetch "https://github.com/jgm/pandoc/releases/download/${PANDOC_VERSION}/pandoc-${PANDOC_VERSION}-linux-$(arch).tar.gz" \
  "$(pick "$PANDOC_SHA256_ARM64" "$PANDOC_SHA256_AMD64")" pandoc.tar.gz
tar -xzf pandoc.tar.gz --strip-components=2 -C /usr/local/bin --no-same-owner "pandoc-${PANDOC_VERSION}/bin/pandoc"
want "pandoc ${PANDOC_VERSION}" pandoc --version

# bun / bunx
BUN_NAME="bun-linux-$(pick aarch64 x64)"
fetch "https://github.com/oven-sh/bun/releases/download/bun-v${BUN_VERSION}/${BUN_NAME}.zip" \
  "$(pick "$BUN_SHA256_ARM64" "$BUN_SHA256_AMD64")" bun.zip
unzip -q bun.zip
install -m 755 "${BUN_NAME}/bun" /usr/local/bin/bun
ln -sf bun /usr/local/bin/bunx
want "${BUN_VERSION}" bun --version

# npm-distributed tools (npm verifies the registry integrity hashes)
npm install -g --no-fund --no-audit --prefix /usr/local "pnpm@${PNPM_VERSION}" "agent-browser@${AGENT_BROWSER_VERSION}"
want "${PNPM_VERSION}" pnpm --version
want "${AGENT_BROWSER_VERSION}" agent-browser --version

cd /; rm -rf /tmp/igor /tmp/tmp.* /root/.npm /root/.cache
