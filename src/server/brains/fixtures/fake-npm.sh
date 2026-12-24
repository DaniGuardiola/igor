#!/bin/bash
# Stands in for npm in the tests of computer/runtime/igor-harness: `npm install --prefix <dir> … <package>@<version>` lays out
# what the real packages put there (Claude Code's binary for linux-arm64, Codex's launcher), as tiny scripts that say their
# version. Each call's arguments go to $FAKE_NPM_LOG. $FAKE_NPM: `fail` (npm fails), `wrong` (what it installs says another
# version), `slow` (it waits for $FAKE_NPM_GO to exist first).
echo "$*" >> "${FAKE_NPM_LOG:-/dev/null}"
[ "${FAKE_NPM:-}" = fail ] && { echo 'npm error network request failed' >&2; exit 1; }
if [ "${FAKE_NPM:-}" = slow ]; then
  while [ ! -e "$FAKE_NPM_GO" ]; do sleep 0.05; done
fi
prefix='' spec=''
while [ $# -gt 0 ]; do
  case $1 in
    --prefix) prefix=$2; shift ;;
    -*) ;;
    *) spec=$1 ;;
  esac
  shift
done
pkg=${spec%@*} v=${spec##*@}
[ "${FAKE_NPM:-}" = wrong ] && v=0.0.1
nm=$prefix/node_modules
mkdir -p "$nm"
echo "{\"dependencies\":{\"$pkg\":\"$v\"}}" > "$prefix/package.json"
case $pkg in
  @anthropic-ai/claude-code)
    mkdir -p "$nm/@anthropic-ai/claude-code/bin" "$nm/@anthropic-ai/claude-code-linux-arm64"
    printf '#!/bin/sh\necho stub; exit 126\n' > "$nm/@anthropic-ai/claude-code/bin/claude.exe"
    printf '#!/bin/sh\n[ "$1" = --version ] && echo "%s (Claude Code)"\n' "$v" > "$nm/@anthropic-ai/claude-code-linux-arm64/claude"
    chmod +x "$nm/@anthropic-ai/claude-code/bin/claude.exe" "$nm/@anthropic-ai/claude-code-linux-arm64/claude" ;;
  @openai/codex)
    mkdir -p "$nm/@openai/codex/bin"
    printf 'const a = process.argv.slice(2).join(" ")\nif (a === "--version") console.log("codex-cli %s")\nelse if (a !== "features list") process.exit(2)\n' "$v" > "$nm/@openai/codex/bin/codex.js" ;;
  *) echo "npm error 404 Not Found - $pkg" >&2; exit 1 ;;
esac
