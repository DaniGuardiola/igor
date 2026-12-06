#!/bin/bash
# computer/test.sh <image>: check an igor computer image before igor uses it.
#
# Runs a throwaway container from <image> with scratch volumes (never igor's real ones), the
# runtime/ helpers mounted read-only as igor mounts them, and a scratch bind mount. Checks every baked
# tool, the pinned harnesses, Chrome on CDP with agent-browser, the desktop, office/media conversions,
# igor-python, the environment in each shell mode, igor-run, the apt recorder and a recreate that
# keeps the volumes. Prints a pass/fail table; exits non-zero if anything failed. Cleans up after
# itself (the image is kept).
#
# Uses the current docker context (set DOCKER_CONTEXT=colima-igor on a Mac). The scratch container is
# capped (it runs next to the live computer) and labeled; leftovers of runs that were killed before
# cleaning up (older than IGOR_TEST_STALE_MIN) are removed first.
#   IGOR_TEST_QUICK=1        only the offline checks: skip the ones that need the network (apt, npm,
#                            uv installs) and the recreate
#   IGOR_TEST_MEMORY         memory cap of the scratch container (default 3g)
#   IGOR_TEST_CPUS           CPU cap (default 2, at most what docker has)
#   IGOR_TEST_STALE_MIN      age in minutes after which another run's leftovers are swept (default 180)
#   IGOR_TEST_BIND_PARENT    host folder the docker daemon can see, for the scratch bind mount
#                            (default: $HOME, which Colima shares)
#   IGOR_TEST_RUNTIME        the runtime/ helpers to mount, when the daemon can't see the ones beside this
#                            script (igor.app's are copied to igor's home)
#   IGOR_TEST_KEEP=1         leave the container and volumes for a look afterwards
set -uo pipefail

IMAGE=${1:-}
[ -n "$IMAGE" ] || { echo "usage: computer/test.sh <image-tag>" >&2; exit 2; }
HERE=$(cd "$(dirname "$0")" && pwd)
# shellcheck source=/dev/null
eval "$(grep -E '^[A-Z0-9_]+=' "$HERE/versions.lock")"

NAME="igor-test-$(LC_ALL=C tr -dc 'a-z0-9' </dev/urandom | head -c 8)"
case "$NAME" in igor-test-????????) ;; *) echo "bad scratch name $NAME" >&2; exit 2 ;; esac
VOL_CONFIG="$NAME-config"
VOL_CACHE="$NAME-cache"
BIND_PARENT=${IGOR_TEST_BIND_PARENT:-$HOME}
START=$(date +%s)
MEMORY=${IGOR_TEST_MEMORY:-3g}
CPUS=${IGOR_TEST_CPUS:-2}
NCPU=$(docker info -f '{{.NCPU}}' 2>/dev/null)
if [[ $NCPU =~ ^[0-9]+$ ]] && [[ $CPUS =~ ^[0-9]+$ ]] && [ "$CPUS" -gt "$NCPU" ]; then CPUS=$NCPU; fi

# leftovers of earlier runs that never cleaned up (killed, VM stopped mid-test): only igor-test's own
# (labeled), and only old ones, so a run going on in parallel is never touched
STALE_S=$((${IGOR_TEST_STALE_MIN:-180} * 60))
stale() { [[ $1 =~ ^[0-9]+$ ]] && [ $((START - $1)) -gt "$STALE_S" ]; }
docker ps -a --filter label=igor.test --format '{{.Names}} {{.Label "igor.test.started"}}' 2>/dev/null | while read -r n t; do
  if [[ $n == igor-test-* ]] && stale "$t"; then echo "removing stale test container $n" >&2; docker rm -f "$n" >/dev/null 2>&1; fi
done
docker volume ls --filter label=igor.test --format '{{.Name}} {{.Label "igor.test.started"}}' 2>/dev/null | while read -r n t; do
  if [[ $n == igor-test-* ]] && stale "$t"; then echo "removing stale test volume $n" >&2; docker volume rm -f "$n" >/dev/null 2>&1; fi
done
find "$BIND_PARENT" -maxdepth 1 -type d -name '.igor-test-bind.*' -mmin "+${IGOR_TEST_STALE_MIN:-180}" -exec rm -rf {} + 2>/dev/null

SCRATCH=$(mktemp -d "$BIND_PARENT/.igor-test-bind.XXXXXX") || { echo "cannot create a scratch folder in $BIND_PARENT" >&2; exit 2; }
chmod 777 "$SCRATCH"

cleanup() {
  if [ "${IGOR_TEST_KEEP:-}" = 1 ]; then
    echo "kept: container $NAME, volumes $VOL_CONFIG $VOL_CACHE, bind $SCRATCH"
    return
  fi
  docker rm -f "$NAME" >/dev/null 2>&1
  docker volume rm -f "$VOL_CONFIG" "$VOL_CACHE" >/dev/null 2>&1
  rm -rf "$SCRATCH"
}
trap cleanup EXIT
trap 'exit 130' INT TERM

docker image inspect "$IMAGE" >/dev/null 2>&1 || { echo "no image $IMAGE" >&2; exit 2; }

# ---- results table ----
RESULTS=()
FAILED=0
record() { # record pass|fail NAME DETAIL
  local detail=${3//$'\n'/ }
  detail=${detail:0:110}
  RESULTS+=("$(printf '%-4s  %-28s %s' "$([ "$1" = pass ] && echo ok || echo FAIL)" "$2" "$detail")")
  [ "$1" = pass ] || FAILED=$((FAILED + 1))
  printf '%-4s  %-28s %s\n' "$([ "$1" = pass ] && echo ok || echo FAIL)" "$2" "$detail" >&2
}
# check NAME EXPECTED_SUBSTRING CMD...: pass when CMD succeeds and prints EXPECTED (empty = anything)
check() {
  local name=$1 want=$2 out rc; shift 2
  out=$("$@" 2>&1); rc=$?
  if [ $rc -eq 0 ] && [[ $out == *"$want"* ]]; then record pass "$name" "$(head -n 1 <<<"$out")"
  else record fail "$name" "exit $rc: $(tail -n 3 <<<"$out")"; fi
}
# shell as the desktop user, the way igor's exec tools run commands
ab() { docker exec -u abc -w /config "$NAME" bash -c "$1"; }
root() { docker exec "$NAME" bash -c "$1"; }

LABELS=(--label igor.test=1 --label "igor.test.started=$START")
run_container() {
  docker run -d --name "$NAME" --hostname "$NAME" "${LABELS[@]}" \
    --memory "$MEMORY" --memory-swap "$MEMORY" --cpus "$CPUS" \
    --shm-size 2g --security-opt seccomp=unconfined --pids-limit 8192 \
    -v "$VOL_CONFIG:/config" -v "$VOL_CACHE:/cache" \
    --tmpfs /run/igor:mode=0755 \
    -v "${IGOR_TEST_RUNTIME:-$HERE/runtime}:/opt/igor/runtime:ro" \
    -v "$SCRATCH:$SCRATCH" \
    -e PUID=1000 -e PGID=1000 -e TZ=UTC -e TITLE=igor -e SUBFOLDER=/computer/ \
    -e SELKIES_MANUAL_WIDTH=1440 -e SELKIES_MANUAL_HEIGHT=900 -e SELKIES_ENABLE_RESIZE=false \
    -e SELKIES_AUDIO_ENABLED=false -e SELKIES_MICROPHONE_ENABLED=false -e START_DOCKER=false \
    -e NO_GAMEPAD=true -e NO_WEBCAM=true \
    "$IMAGE" >/dev/null
}
# wait_ready SECONDS: Chrome answers on CDP (it starts after the desktop)
wait_ready() {
  local i
  for ((i = 0; i < $1; i += 2)); do
    docker exec "$NAME" curl -fs --max-time 2 http://127.0.0.1:9222/json/version >/dev/null 2>&1 && return 0
    sleep 2
  done
  return 1
}

echo "testing $IMAGE in $NAME (memory $MEMORY, $CPUS CPUs${IGOR_TEST_QUICK:+, offline checks only})" >&2
docker volume create "${LABELS[@]}" "$VOL_CONFIG" >/dev/null && docker volume create "${LABELS[@]}" "$VOL_CACHE" >/dev/null || { echo "docker volume create failed" >&2; exit 1; }
if ! run_container; then echo "docker run failed" >&2; exit 1; fi

# ---------------------------------------------------------------- boot
if wait_ready 240; then record pass "boot: Chrome on CDP 9222" "$(docker exec "$NAME" bash -c 'curl -fs http://127.0.0.1:9222/json/version | jq -r .Browser')"
else record fail "boot: Chrome on CDP 9222" "not up after 240 s: $(docker logs --tail 5 "$NAME" 2>&1)"; fi
check "boot: Selkies on :3000" "" docker exec "$NAME" curl -fs -o /dev/null -w '%{http_code}' http://127.0.0.1:3000/computer/
check "chrome flags" "--accept-lang=en-US,en" docker exec "$NAME" pgrep -u abc -af -- '--user-data-dir=/config/chrome'
check "boot: places + owners" "abc abc abc abc abc abc" root 'stat -c %U /config/workspace /config/scratch /cache/npm /cache/uv /run/igor/sessions /config/.igor | xargs'
check "svc-igor-status" "generatedAt" root 'for i in $(seq 1 15); do [ -s /run/igor/status.json ] && break; sleep 1; done; jq -c "{generatedAt, mem: .memory.currentBytes, sessions}" /run/igor/status.json'

# ---------------------------------------------------------------- versions
VERSIONS='
node --version|v'"$NODE_VERSION"'
npm --version|.
pnpm --version|'"$PNPM_VERSION"'
bun --version|'"$BUN_VERSION"'
tsx --version|tsx
tsc --version|Version
uv --version|uv '"$UV_VERSION"'
python3 --version|Python 3
python --version|Python 3
igor-python --version|Python 3
pipx --version|.
gh --version|'"$GH_VERSION"'
yq --version|'"$YQ_VERSION"'
typst --version|'"$TYPST_VERSION"'
agent-browser --version|'"$AGENT_BROWSER_VERSION"'
claude --version|'"$CLAUDE_CODE_VERSION"'
codex --version|'"$CODEX_VERSION"'
git --version|git version
git lfs version|git-lfs
rg --version|ripgrep
fd --version|fd
bat --version|bat
jq --version|jq
tmux -V|tmux
sqlite3 --version|.
psql --version|psql (PostgreSQL)
parallel --version|GNU parallel
cmake --version|cmake version
whois --version|Version
command -v traceroute|traceroute
unar --version|.
http --version|.
mlr --version|mlr
shellcheck --version|ShellCheck
gcc --version|gcc
make --version|Make
ffmpeg -version|ffmpeg
pandoc --version|pandoc '"$PANDOC_VERSION"'
soffice --version|LibreOffice
tesseract --version|tesseract
qpdf --version|qpdf
gs --version|.
mutool -v|mutool
exiftool -ver|.
magick -version|ImageMagick
dot -V|graphviz
zbarimg --version|.
qrencode --version|qrencode
ocrmypdf --version|.
yt-dlp --version|.
xdotool --version|xdotool
/usr/local/lib/igor-browser --version|.
7z i|7-Zip
command -v inotifywait|inotifywait
trash --version|.
command -v sponge|sponge
'
while IFS='|' read -r cmd want; do
  [ -n "$cmd" ] || continue
  check "$cmd" "$want" ab "$cmd"
done <<<"$VERSIONS"

check "codex loads its config" "" ab 'codex features list >/dev/null'
check "claude config dir" "/config/.claude" ab 'claude --version >/dev/null && echo "$CLAUDE_CONFIG_DIR"'

# ---------------------------------------------------------------- environment in every mode
ENV_PROBE='echo "$NPM_CONFIG_PREFIX $UV_CACHE_DIR $npm_config_cache $CLAUDE_CONFIG_DIR $CODEX_HOME ${VIRTUAL_ENV:-novenv} $(command -v python3) $(command -v python) $(command -v bwrap) $BWRAP $(command -v igor-run) ${PATH%%:*}"'
ENV_WANT="/config/.local /cache/uv /cache/npm /config/.claude /config/.codex novenv /usr/bin/python3 /usr/bin/python /opt/igor/bin/bwrap /usr/bin/bwrap /opt/igor/runtime/igor-run /opt/igor/bin"
check "env: bash -c" "$ENV_WANT" docker exec -u abc "$NAME" bash -c "$ENV_PROBE"
check "env: bash -lc" "$ENV_WANT" docker exec -u abc "$NAME" bash -lc "$ENV_PROBE"
check "env: interactive bash" "$ENV_WANT" docker exec -u abc "$NAME" bash -ic "$ENV_PROBE"
check "env: sh -c" "/config/.local /cache/uv /cache/npm /config/.claude" docker exec -u abc "$NAME" sh -c 'echo "$NPM_CONFIG_PREFIX $UV_CACHE_DIR $npm_config_cache $CLAUDE_CONFIG_DIR"'
check "env: plain docker exec" "/config/.local/share/uv/tools" docker exec -u abc "$NAME" printenv UV_TOOL_DIR
check "env: plain exec PATH" "/opt/igor/runtime" docker exec -u abc "$NAME" printenv PATH
# igor's current exec tools pass their own PATH; BASH_ENV still puts the computer's dirs on it
check "env: igor exec PATH" "/opt/igor/runtime/igor-run" docker exec -u abc -e PATH=/usr/local/bin:/usr/bin:/bin "$NAME" bash -c 'command -v igor-run'
# the base image's VIRTUAL_ENV=/lsiopy is gone for plain execs too (uv would install into it)
check "env: plain exec no lsiopy venv" "novenv" docker exec -u abc "$NAME" sh -c 'echo "${VIRTUAL_ENV:-novenv}"'
check "env: uv not on /lsiopy" "No virtual environment found" docker exec -u abc -w /tmp "$NAME" sh -c 'uv pip install --dry-run six 2>&1; true'
# nested shells keep what the caller put first: an activated venv, a project's node_modules/.bin
check "env: venv survives nested bash" "/config/scratch/t-venv/bin/python3 /config/scratch/t-venv" ab 'cd /config/scratch && python3 -m venv t-venv && . t-venv/bin/activate && bash -c "echo \$(command -v python3) \$VIRTUAL_ENV"; rm -rf /config/scratch/t-venv'
check "env: local bin first in nested bash" "/config/scratch/t-proj/node_modules/.bin/tsc" ab 'mkdir -p /config/scratch/t-proj/node_modules/.bin && ln -sf /usr/bin/true /config/scratch/t-proj/node_modules/.bin/tsc && PATH=/config/scratch/t-proj/node_modules/.bin:$PATH bash -c "command -v tsc"; rm -rf /config/scratch/t-proj'
check "bwrap is bubblewrap" "bubblewrap" ab 'bwrap --version'
check "git commit works" "igor <igor@localhost>" ab 'd=$(mktemp -d) && cd "$d" && git init -q && echo x > f && git add f && git commit -qm t && git log -1 --format="%an <%ae> %D"; rm -rf "$d"'
check "igor-run pins harnesses" "$CLAUDE_CODE_VERSION" ab 'mkdir -p /config/.local/bin && printf "#!/bin/sh\necho shadow\n" > /config/.local/bin/claude && chmod +x /config/.local/bin/claude; out=$(igor-run t-pin claude --version 2>&1); rm -f /config/.local/bin/claude; echo "$out"; [[ $out != *shadow* ]]'

# ---------------------------------------------------------------- browser and desktop
cat > "$SCRATCH/page.html" <<'EOF'
<!doctype html><title>igor test page</title><h1>Hello from igor test</h1><button>Press me</button>
EOF
chmod 644 "$SCRATCH/page.html"
AB="docker exec -u abc -e AGENT_BROWSER_SESSION=igor-test $NAME"
check "browser open" "" $AB browser open "file://$SCRATCH/page.html"
check "browser snapshot" "Press me" $AB browser snapshot -i
check "browser screenshot" "PNG image" $AB bash -c 'browser screenshot /tmp/ab.png >/dev/null && file /tmp/ab.png'
root 'touch /run/igor/takeover'
if $AB browser snapshot >/dev/null 2>&1; then record fail "browser refuses in takeover" "ran while /run/igor/takeover existed"
else record pass "browser refuses in takeover" "exit $? while the flag is set"; fi
root 'rm -f /run/igor/takeover'
$AB browser close >/dev/null 2>&1
check "desktop screenshot" "1440x900" ab 'import -window root /tmp/desk.png && identify /tmp/desk.png'
check "xdotool on :1" "" ab 'xdotool getdisplaygeometry'

# ---------------------------------------------------------------- documents, media, python
check "soffice docx->pdf" "PDF document" ab 'cd /tmp && printf "hello igor\n" > t.txt && soffice --headless --convert-to docx t.txt >/dev/null 2>&1 && soffice --headless --convert-to pdf t.docx >/dev/null 2>&1 && file t.pdf'
check "pandoc md->html" "<h1" ab 'printf "# Hi\n\nigor\n" | pandoc -f markdown -t html'
check "pandoc md->pdf (typst)" "PDF document" ab 'cd /tmp && printf "# Hi\n\nigor\n" > t.md && pandoc t.md -o tp.pdf --pdf-engine=typst && file tp.pdf'
check "ffmpeg encode" "ISO Media" ab 'ffmpeg -loglevel error -f lavfi -i testsrc=duration=1:size=320x240:rate=10 -pix_fmt yuv420p -y /tmp/t.mp4 && file /tmp/t.mp4'
check "tesseract ocr" "igor" ab 'convert -size 400x100 xc:white -pointsize 48 -fill black -annotate +20+70 igor /tmp/o.png 2>/dev/null && tesseract /tmp/o.png - 2>/dev/null'
check "igor-python libs" "ok" ab 'igor-python -c "import pandas, numpy, matplotlib, openpyxl, xlsxwriter, docx, pptx, pypdf, pdfplumber, reportlab, PIL, lxml, bs4, httpx, requests, yaml, duckdb, markitdown; print(\"ok\", pandas.__version__)"'
check "duckdb sql" "42" ab 'igor-python -c "import duckdb; print(duckdb.sql(\"select 42 as x\").fetchall()[0][0])"'
check "markitdown" "Hello from igor test" ab "igor-python -m markitdown '$SCRATCH/page.html'"
check "node globals require()" "ok" ab 'cd /tmp && node -e "require(\"docx\"); require(\"pptxgenjs\"); console.log(\"ok\")"'
check "pip is PEP 668 guarded" "externally-managed" ab 'pip install --dry-run requests 2>&1; true'

# ---------------------------------------------------------------- mounts
check "scratch bind write" "from-container" ab "echo from-container > '$SCRATCH/probe' && cat '$SCRATCH/probe'"
if [ "$(cat "$SCRATCH/probe" 2>/dev/null)" = from-container ]; then record pass "scratch bind seen on host" "$(ls -ln "$SCRATCH/probe" | awk '{print "uid " $3 " gid " $4}')"
else record fail "scratch bind seen on host" "the host doesn't see $SCRATCH/probe (is $BIND_PARENT shared with the docker VM?)"; fi
check "runtime mount read-only" "Read-only" ab 'touch /opt/igor/runtime/x 2>&1; true'
check "sudo" "root" ab 'sudo -n whoami'
check "locales" "es_ES.utf8" ab 'locale -a | grep es_ES'

# ---------------------------------------------------------------- igor-run
check "igor-run stdio + exit" "hi rc=7" ab 'out=$(echo hi | igor-run t-io bash -c "cat; exit 7"); echo "$out rc=$?"'
check "igor-run IGOR_SESSION" "t-env" ab 'igor-run t-env bash -c "echo \$IGOR_SESSION"'
docker exec -d -u abc "$NAME" igor-run t-kill bash -c 'setsid nohup sleep 3601 >/dev/null 2>&1 & sleep 3602 & sleep 3603'
sleep 2
check "igor-run pidfile = pgid" "same" ab 'pid=$(cat /run/igor/sessions/t-kill.pid) && [ "$(ps -o pgid= -p "$pid" | tr -d " ")" = "$pid" ] && echo same'
check "igor-run --list" "t-kill" ab 'igor-run --list'
check "igor-run --kill" "group gone, daemon kept" ab 'igor-run --kill t-kill; sleep 0.5; if pgrep -f "sleep 360[23]" >/dev/null; then echo "group still alive"; elif ! pgrep -f "sleep 360[1]" >/dev/null; then echo "setsid daemon was killed"; elif [ -e /run/igor/sessions/t-kill.pid ]; then echo "pidfile left"; else echo "group gone, daemon kept"; fi'
docker exec -d -u abc "$NAME" igor-run t-all-1 sleep 3604
docker exec -d -u abc "$NAME" igor-run t-all-2 sleep 3605
sleep 1
check "igor-run --kill-all" "none left" ab 'igor-run --kill-all; sleep 0.3; pgrep -f "sleep 360[45]" >/dev/null && echo "still running" || { ls /run/igor/sessions/*.pid >/dev/null 2>&1 && echo "pidfiles left" || echo "none left"; }'
ab 'pkill -f "sleep 360[1]"' >/dev/null 2>&1
check "status lists sessions" "\"session\":\"t-st\"" ab 'igor-run t-st sleep 30 & sleep 1; sudo /opt/igor/runtime/igor-status && jq -c .sessions /run/igor/status.json; igor-run --kill t-st'

check "inventory: base files left out" "clean" ab 'if ! /opt/igor/runtime/igor-inventory; then echo "inventory failed"; elif jq -e "[.localBin[].name] | any(. == \"proot\" or . == \"bwrap\" or . == \"jq\" or . == \"pversion\" or . == \"ncat\")" /config/.igor/inventory.json >/dev/null; then jq -c "[.localBin[].name]" /config/.igor/inventory.json; else echo clean; fi'
check "inventory: shadowing flagged" "/usr/local/bin/gh" ab 'printf "#!/bin/sh\n" > /config/.local/bin/gh && chmod +x /config/.local/bin/gh && /opt/igor/runtime/igor-inventory; rm -f /config/.local/bin/gh; jq -r ".localBin[] | select(.name == \"gh\") | .shadows" /config/.igor/inventory.json'

# ---------------------------------------------------------------- apt recorder, inventory, recreate
if [ "${IGOR_TEST_QUICK:-}" != 1 ]; then
  check "apt install recorded" "hello" ab 'sudo apt-get update -qq >/dev/null 2>&1 && sudo DEBIAN_FRONTEND=noninteractive apt-get install -y -qq --no-install-recommends hello >/dev/null 2>&1 && grep -x hello /config/.igor/apt-packages.txt'
  check "baked packages not recorded" "clean" ab 'grep -Exq "ffmpeg|git|google-chrome-stable" /config/.igor/apt-packages.txt && echo "baked package listed" || echo clean'
  check "user installs persist (npm/uv)" "cowsay" ab 'npm i -g cowsay@1.6.0 >/dev/null 2>&1 && uv tool install pycowsay==0.0.0.2 >/dev/null 2>&1 && ls /config/.local/bin | xargs'
  check "inventory" "hello" ab '/opt/igor/runtime/igor-inventory && jq -c "{apt: [.apt[].name], uv: [.uv[].name], npm: [.npm[].name]}" /config/.igor/inventory.json'
  check "inventory: tool links not listed twice" "clean" ab 'if jq -e "[.localBin[].name] | any(. == \"cowsay\" or . == \"pycowsay\")" /config/.igor/inventory.json >/dev/null; then jq -c "[.localBin[].name]" /config/.igor/inventory.json; else echo clean; fi'
  # a name apt can't install (renamed, gone from Debian) must not cost the others or drop out
  root 'echo igor-no-such-package >> /config/.igor/apt-packages.txt'
  # an image upgrade = a new container on the same volumes
  docker rm -f "$NAME" >/dev/null
  run_container
  if wait_ready 240; then record pass "recreate: boots again" "same volumes"; else record fail "recreate: boots again" "CDP not up"; fi
  check "recreate: apt extra back" "Hello, world" ab 'for i in $(seq 1 90); do command -v hello >/dev/null && break; sleep 2; done; hello'
  check "recreate: failed apt name kept" "kept hello igor-no-such-package" ab 'for i in $(seq 1 90); do grep -q "done; still pending" /config/.igor/apt-reinstall.log 2>/dev/null && break; sleep 2; done; echo "kept $(grep -xE "hello|igor-no-such-package" /config/.igor/apt-packages.txt | xargs)"'
  check "recreate: apt still records" "pending kept" ab 'sudo DEBIAN_FRONTEND=noninteractive apt-get install -y -qq --no-install-recommends cowsay >/dev/null 2>&1; grep -qx igor-no-such-package /config/.igor/apt-packages.txt && grep -qx cowsay /config/.igor/apt-packages.txt && echo "pending kept"'
  check "recreate: user tools kept" "cowsay" ab 'command -v cowsay pycowsay'
fi

# ---------------------------------------------------------------- report
echo
printf 'igor computer image test: %s (%ss)\n' "$IMAGE" "$(($(date +%s) - START))"
printf '%s\n' "${RESULTS[@]}"
TOTAL=${#RESULTS[@]}
if [ "$FAILED" -eq 0 ]; then echo "PASS: $TOTAL/$TOTAL"; exit 0; fi
echo "FAIL: $FAILED of $TOTAL checks failed"
exit 1
