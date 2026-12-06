# igor: the computer's environment for every shell. Sourced by /etc/profile (login shells), from the
# top of /etc/bash.bashrc (interactive shells) and through BASH_ENV (non-interactive bash: `bash -c`,
# the harnesses' Bash tools). The same values are the image's ENV, so plain `docker exec` sees them too.
# Keep it POSIX, silent and fast.

# lasting user installs go to /config (survives image upgrades); caches go to /cache (wipe any time)
export NPM_CONFIG_PREFIX=/config/.local
export PNPM_HOME=/config/.local/share/pnpm
export BUN_INSTALL=/config/.bun
export UV_TOOL_DIR=/config/.local/share/uv/tools UV_TOOL_BIN_DIR=/config/.local/bin
export UV_PYTHON_INSTALL_DIR=/config/.local/share/uv/python
export PIPX_HOME=/config/.local/share/pipx PIPX_BIN_DIR=/config/.local/bin
export CARGO_HOME=/config/.cargo GOPATH=/config/go
export npm_config_cache=/cache/npm UV_CACHE_DIR=/cache/uv PIP_CACHE_DIR=/cache/pip
# global npm libraries (docx, pptxgenjs, user installs) can be require()d from any script
export NODE_PATH=/config/.local/lib/node_modules:/usr/local/lib/node_modules
# the desktop the agent drives (the stream's X server on :1)
export DISPLAY="${DISPLAY:-:1}" XAUTHORITY="${XAUTHORITY:-/config/.XDG/Xauthority}"
# the harnesses keep their logins and sessions on the volume
export CLAUDE_CONFIG_DIR=/config/.claude CODEX_HOME=/config/.codex
# the harnesses' sandboxes need the real bubblewrap (the base image puts a proot stand-in in ~/.local/bin)
export BWRAP=/usr/bin/bwrap
export DO_NOT_TRACK=1 DISABLE_AUTOUPDATER=1 GH_NO_UPDATE_NOTIFIER=1 NPM_CONFIG_UPDATE_NOTIFIER=false NPM_CONFIG_FUND=false

# /lsiopy is the desktop stream's private Python: it goes last so `python3` is Debian's, and its venv
# is never the active one. A venv someone activated themselves is left alone.
[ "${VIRTUAL_ENV:-}" = /lsiopy ] && unset VIRTUAL_ENV
# PATH: the computer's dirs that are missing go in front (/opt/igor/bin first: pinned tools that must
# win over user installs, such as the real bwrap); what the caller already has keeps its order, so a
# venv's bin, node_modules/.bin or `uv run`'s env stay ahead in nested shells.
_igor_rest=
_igor_ifs=$IFS
IFS=:
for _igor_d in $PATH; do
  case "$_igor_d" in '' | /lsiopy/bin) continue ;; esac
  case ":$_igor_rest:" in *":$_igor_d:"*) ;; *) _igor_rest="${_igor_rest:+$_igor_rest:}$_igor_d" ;; esac
done
_igor_add=
for _igor_d in /opt/igor/bin /config/.local/bin /config/.local/share/pnpm /config/.bun/bin /config/.cargo/bin /config/go/bin /opt/igor/runtime /usr/local/sbin /usr/local/bin /usr/sbin /usr/bin /sbin /bin; do
  case ":$_igor_rest:" in *":$_igor_d:"*) ;; *) _igor_add="${_igor_add:+$_igor_add:}$_igor_d" ;; esac
done
IFS=$_igor_ifs
PATH="${_igor_add:+$_igor_add:}${_igor_rest:+$_igor_rest:}/lsiopy/bin"
export PATH
unset _igor_rest _igor_add _igor_ifs _igor_d
