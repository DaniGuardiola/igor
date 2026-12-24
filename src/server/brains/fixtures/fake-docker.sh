#!/bin/bash
# Stands in for the docker CLI in tests: logs each call (its arguments, and whether the owner's API key
# reached it through its environment) to $FAKE_DOCKER_LOG, and answers the few commands Claude's
# brain sends. A Claude process is `cat`: it reads until the SDK closes its stdin. $FAKE_CLAUDE is its
# sign-in: `account` (what status says while signed in), `down` (the computer isn't there) and
# `refuses` (Claude processes answer, with that nobody is signed in, or "full"). The process that only lists the models
# is fake-claude-models.mjs.
# One write per call (cat's, not two printfs): two calls at once would otherwise mix their lines.
cat >> "${FAKE_DOCKER_LOG:-/dev/null}" <<CALL
ARGV $*
KEY_ENV=${ANTHROPIC_API_KEY:-}
CALL
if [ -e "$FAKE_CLAUDE/down" ]; then
  echo 'Error response from daemon: No such container: igor-computer' >&2
  exit 1
fi
args=" $* "
case "$args" in
  *" auth status --json "*)
    if [ -n "${ANTHROPIC_API_KEY:-}" ]; then echo '{"loggedIn": true, "authMethod": "api_key", "apiKeySource": "ANTHROPIC_API_KEY"}'
    elif [ -e "$FAKE_CLAUDE/account" ]; then cat "$FAKE_CLAUDE/account"
    else echo '{"loggedIn": false, "authMethod": "none", "loginExpiresAt": null}'; exit 1; fi ;;
  *" auth logout --json "*) rm -f "$FAKE_CLAUDE/account"; echo '{"message": "Successfully logged out from your Anthropic account."}' ;;
  *" curl "*) cat > "$FAKE_CLAUDE/callback.new"; mv "$FAKE_CLAUDE/callback.new" "$FAKE_CLAUDE/callback"; printf '302 https://platform.claude.com/oauth/code/success?app=claude-code' ;;
  *" --kill "*|*" --kill-all "*|*" mkdir "*) exit 0 ;;
  *"/igor-claude-login "*) exec "$FAKE_JS" "$(dirname "$0")/fake-claude-login.mjs" ;;
  *"/igor-run claude-models-"*) exec "$FAKE_JS" "$(dirname "$0")/fake-claude-models.mjs" "$FAKE_CLAUDE" ;;
  *"/igor-run claude-"*) if [ -e "$FAKE_CLAUDE/refuses" ]; then exec "$FAKE_JS" "$(dirname "$0")/fake-claude-refused.mjs" "$(cat "$FAKE_CLAUDE/refuses")" "$@"; else exec cat > /dev/null; fi ;;
  *) exit 0 ;;
esac
