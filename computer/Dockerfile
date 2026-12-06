# igor's computer: a persistent XFCE desktop (Selkies web stream) with Google Chrome on CDP 9222,
# the agent harnesses (Claude Code, Codex) and a generously stocked toolbox, so agents rarely install.
# Everything the agents change lives in volumes: /config (home, logins, Chrome, workspace, user
# installs) and /cache (package caches). Helpers that change often (igor-run, browser, guide.md, …)
# are not baked: igor mounts computer/runtime read-only at /opt/igor/runtime.
#
# Pins live in versions.lock and packages/*.txt. Layers go from least to most often changed. The tag
# is igor-computer:<sha12>, a hash of the build context: this folder minus what .dockerignore leaves
# out (src/server/computer/image-hash.ts); computer/test.sh <tag> checks an image before igor uses it.
#
# Build: docker build -t igor-computer:<sha12> computer/   (works with BuildKit and the legacy builder)

# keep identical to BASE_IMAGE in versions.lock (a test checks)
ARG BASE_IMAGE=lscr.io/linuxserver/webtop@sha256:8672c5d53a7612c1f41eb080bb6354699bcbad175acdab3bf9c2c75feaf5f99a

# versions.lock split by layer, so bumping a harness doesn't rebuild the toolbox (a COPY --from is
# cached by content)
FROM ${BASE_IMAGE} AS locks
COPY versions.lock /igor/versions.lock
RUN set -eu; cd /igor; \
  grep -E '^CHROME_' versions.lock > chrome.lock; \
  grep -E '^(NODE|GH|YQ|UV|TYPST|PANDOC|BUN|PNPM|AGENT_BROWSER)_' versions.lock > tools.lock; \
  grep -E '^(CLAUDE_CODE|CODEX)_' versions.lock > harness.lock

FROM ${BASE_IMAGE}
ENV TITLE=igor
# the build never writes into the /config volume (HOME is put back at the end)
ENV HOME=/root

# 1. Debian packages (the bulk: office, media, fonts, build tools)
COPY install/lib.sh install/apt.sh packages/apt.txt /tmp/igor/
RUN bash /tmp/igor/apt.sh

# 2. Google Chrome
COPY install/lib.sh install/chrome.sh /tmp/igor/
COPY --from=locks /igor/chrome.lock /tmp/igor/
RUN bash /tmp/igor/chrome.sh

# 3. Node, pnpm, agent-browser, bun, uv, gh, yq, typst, pandoc (pinned and checksummed)
COPY install/lib.sh install/tools.sh /tmp/igor/
COPY --from=locks /igor/tools.lock /tmp/igor/
RUN bash /tmp/igor/tools.sh

# 4. igor-python (/opt/igor/py) and the uv tools (ocrmypdf, yt-dlp)
COPY install/lib.sh install/python.sh packages/python.txt packages/uv.txt /tmp/igor/
RUN bash /tmp/igor/python.sh

# 5. global npm packages
COPY install/lib.sh install/npm.sh packages/npm.txt /tmp/igor/
RUN bash /tmp/igor/npm.sh

# 6. the harnesses: Claude Code (paired with igor's Agent SDK) and Codex
COPY install/lib.sh install/harness.sh /tmp/igor/
COPY --from=locks /igor/harness.lock /tmp/igor/
RUN bash /tmp/igor/harness.sh

# 7. igor's files: services, boot script, environment, apt recorder, Chrome launcher and policies
COPY root/ /
COPY versions.lock /etc/igor/versions.lock
RUN set -eux; \
  chmod 755 /usr/local/bin/igor-* /custom-cont-init.d/* /etc/s6-overlay/s6-rc.d/svc-chrome/run \
    /etc/s6-overlay/s6-rc.d/svc-igor-status/run; \
  # every way of opening "the browser" goes to the one persistent profile
  for f in /usr/share/applications/google-chrome.desktop /usr/share/applications/chromium.desktop; do \
    if [ -f "$f" ]; then sed -i -E 's#^Exec=[^ ]+#Exec=/usr/local/bin/igor-chrome#' "$f"; fi; \
  done; \
  for n in google-chrome google-chrome-stable chromium x-www-browser; do ln -sf /usr/local/bin/igor-chrome "/usr/local/bin/$n"; done; \
  # interactive shells get igor's environment too (Debian's /etc/profile resets PATH; bashrc is
  # read by non-login interactive shells, before its own early return)
  sed -i '1i [ -r /etc/profile.d/igor.sh ] && . /etc/profile.d/igor.sh' /etc/bash.bashrc; \
  # what the image installs by hand: the apt recorder lists only what agents add on top
  apt-mark showmanual | sed 's/:[a-z0-9]*$//' | LC_ALL=C sort -u > /etc/igor/baseline-manual.txt; \
  mkdir -p /opt/igor/runtime /opt/igor/bin /cache /run/igor; \
  # /opt/igor/bin is first on PATH: tools that must win over user installs in /config/.local/bin,
  # where the base image puts proot as a `bwrap` stand-in (the harnesses' sandboxes need the real one)
  ln -sf /usr/bin/bwrap /opt/igor/bin/bwrap; \
  # a default git identity, so the first commit works (a user's ~/.gitconfig overrides it)
  git config --system user.name igor; \
  git config --system user.email igor@localhost; \
  git config --system init.defaultBranch main; \
  # nothing of the build may land in the /config volume
  if [ -n "$(ls -A /config 2>/dev/null)" ]; then ls -la /config; echo "the build wrote into /config" >&2; exit 1; fi

# The environment, also for plain `docker exec` (no shell). /etc/profile.d/igor.sh sets the same for
# shells (login, interactive, and non-interactive through BASH_ENV). /lsiopy (the stream's Python)
# goes last so `python3` is Debian's, and its venv is not the active one (VIRTUAL_ENV is cleared).
ENV HOME=/config \
  BASH_ENV=/etc/profile.d/igor.sh \
  VIRTUAL_ENV="" \
  BWRAP=/usr/bin/bwrap \
  PATH=/opt/igor/bin:/config/.local/bin:/config/.local/share/pnpm:/config/.bun/bin:/config/.cargo/bin:/config/go/bin:/opt/igor/runtime:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin:/lsiopy/bin \
  NPM_CONFIG_PREFIX=/config/.local \
  PNPM_HOME=/config/.local/share/pnpm \
  BUN_INSTALL=/config/.bun \
  UV_TOOL_DIR=/config/.local/share/uv/tools \
  UV_TOOL_BIN_DIR=/config/.local/bin \
  UV_PYTHON_INSTALL_DIR=/config/.local/share/uv/python \
  PIPX_HOME=/config/.local/share/pipx \
  PIPX_BIN_DIR=/config/.local/bin \
  CARGO_HOME=/config/.cargo \
  GOPATH=/config/go \
  npm_config_cache=/cache/npm \
  UV_CACHE_DIR=/cache/uv \
  PIP_CACHE_DIR=/cache/pip \
  NODE_PATH=/config/.local/lib/node_modules:/usr/local/lib/node_modules \
  CLAUDE_CONFIG_DIR=/config/.claude \
  CODEX_HOME=/config/.codex \
  XAUTHORITY=/config/.XDG/Xauthority \
  DO_NOT_TRACK=1 \
  DISABLE_AUTOUPDATER=1 \
  GH_NO_UPDATE_NOTIFIER=1 \
  NPM_CONFIG_UPDATE_NOTIFIER=false \
  NPM_CONFIG_FUND=false

HEALTHCHECK --interval=60s --timeout=10s --start-period=90s --retries=3 \
  CMD curl -fs http://127.0.0.1:9222/json/version >/dev/null && curl -fs -o /dev/null http://127.0.0.1:3000/computer/ || exit 1
