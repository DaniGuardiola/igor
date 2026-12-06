#!/bin/bash
# Stands in for the docker CLI in tests: logs each call (its arguments, and whether the Claude token
# reached it through its environment) to $FAKE_DOCKER_LOG, and answers the few commands Claude's
# brain sends. A Claude process is `cat`: it reads until the SDK closes its stdin.
{
  printf 'ARGV %s\n' "$*"
  printf 'TOKEN_ENV=%s\n' "${CLAUDE_CODE_OAUTH_TOKEN:-}"
} >> "${FAKE_DOCKER_LOG:-/dev/null}"
args=" $* "
case "$args" in
  *" auth status --json "*)
    if [ -n "${CLAUDE_CODE_OAUTH_TOKEN:-}" ]; then echo '{"loggedIn": true, "authMethod": "oauth_token"}'; else echo '{"loggedIn": false, "authMethod": "none"}'; exit 1; fi ;;
  *" --kill "*|*" --kill-all "*|*" mkdir "*) exit 0 ;;
  *"/igor-run claude-"*) exec cat > /dev/null ;;
  *) exit 0 ;;
esac
