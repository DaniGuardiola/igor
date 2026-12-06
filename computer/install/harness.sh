#!/bin/bash
# The agent harnesses: Claude Code (paired with the Agent SDK igor uses) and Codex, pinned.
. /tmp/igor/lib.sh
. /tmp/igor/harness.lock
npm install -g --no-fund --no-audit --prefix /usr/local \
  "@anthropic-ai/claude-code@${CLAUDE_CODE_VERSION}" "@openai/codex@${CODEX_VERSION}"
want "${CLAUDE_CODE_VERSION}" claude --version
want "${CODEX_VERSION}" codex --version
rm -rf /tmp/igor /root/.npm /root/.cache /root/.claude* /root/.codex
