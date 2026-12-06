# Build-time helpers for the igor computer image (sourced by the install scripts).
set -euo pipefail
export DEBIAN_FRONTEND=noninteractive

# pkglist FILE: the entries of a package list (comments and blank lines dropped)
pkglist() { sed -e 's/#.*//' -e 's/[[:space:]]*$//' -e 's/^[[:space:]]*//' "$1" | grep -v '^$' || true; }

# arch: arm64 | amd64 (Debian names)
arch() { dpkg --print-architecture; }

# pick ARM64_VALUE AMD64_VALUE: the value for this architecture
pick() { case "$(arch)" in arm64) echo "$1" ;; amd64) echo "$2" ;; *) echo "unsupported architecture $(arch)" >&2; return 1 ;; esac; }

# fetch URL SHA256 OUT: download and verify, or fail the build
fetch() {
  curl -fsSL --retry 4 --retry-delay 3 -o "$3" "$1"
  echo "$2  $3" | sha256sum -c - >/dev/null || { echo "checksum mismatch for $1" >&2; sha256sum "$3" >&2; return 1; }
}

# want TEXT CMD...: run CMD (a --version) and fail the build unless its output contains TEXT
want() {
  local text=$1 out; shift
  out=$("$@" 2>&1) || { echo "'$*' failed: $out" >&2; return 1; }
  [[ $out == *"$text"* ]] || { echo "'$*' printed '$out', expected '$text'" >&2; return 1; }
  echo "$* -> ${out%%$'\n'*}"
}
