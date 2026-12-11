# Your computer

A Debian 13 Linux desktop (XFCE, 1440×900, display `:1`) that is yours to work on. You are the user
`abc`, home is `/config`, and `sudo` works without a password. igor's owner can watch the screen and
take it over.

## What's installed

- **Shell:** git, git-lfs, gh, rg, fd, bat, jq, yq, mlr, sqlite3, http (HTTPie), curl, wget, tmux,
  tree, lsof, strace, dig, whois, traceroute, nc, socat, rsync, 7z, unar, zip, xmlstarlet, shellcheck,
  GNU `parallel`, moreutils (`sponge`), inotify-tools, trash-cli, psql, vim, nano.
- **Languages:** Node 24 (npm, pnpm, bun, tsx, tsc), Python 3.13 (`python` and `python3`, `pipx`,
  `uv`, `uvx`), gcc/make (build-essential), cmake, pkg-config.
- **`igor-python`:** Python with pandas, numpy, matplotlib, openpyxl, xlsxwriter, python-docx,
  python-pptx, pypdf, pdfplumber, reportlab, pillow, lxml, beautifulsoup4, httpx, requests, pyyaml,
  tabulate, duckdb (SQL over CSV/Parquet/JSON files) and markitdown (`igor-python -m markitdown
  file.pdf` turns documents into Markdown). It has no pip: for one more library on top of these, run
  `uv run --python /opt/igor/py/bin/python --with lib python script.py`.
  Node scripts can `require('docx')` and `require('pptxgenjs')` from anywhere.
- **Documents and media:** LibreOffice (`soffice --headless --convert-to pdf file.docx`), pandoc
  (PDFs with `--pdf-engine=typst`; there is no LaTeX), typst, qpdf, ghostscript, mutool, poppler
  (`pdftotext`, `pdftoppm`), ocrmypdf, tesseract (English, Spanish), ImageMagick, exiftool, ffmpeg,
  yt-dlp, graphviz (`dot`), rsvg-convert, cwebp, qrencode, zbarimg.
- **Desktop:** Google Chrome (always running), xdotool, wmctrl, and `import -window root "$f"` for a
  screenshot of the whole screen. Screenshot only when you need to see, to a file of your own
  (`f=$(mktemp --suffix=.png)`): other agents share this computer.
- **Harnesses:** `claude` and `codex`, pinned to the versions igor drives.
- **git** commits as `igor <igor@localhost>` unless you set another identity (`git config --global`).

`cat /etc/igor/versions.lock` lists the pinned versions.

## The browser

There is one Chrome, with one persistent profile (logins stay). Drive it with **`browser`**, which is
agent-browser connected to it: `browser open <url>`, `browser snapshot -i`, `browser click @e3`,
`browser fill @e5 "text"`, `browser screenshot "$(mktemp --suffix=.png)"`, `browser tab list`, `browser --help`.
Your tabs belong to your session (`$AGENT_BROWSER_SESSION`), and the browser keeps you on yours: `browser open`
uses your tab, `browser tab new <url>` opens another one for you. Others (helpers, the owner) use the same Chrome at
the same time. Never close or use tabs you didn't open, and never run `close --all`. To wait for a page, use
`browser wait --text "…"`, `browser wait --load load` or `browser wait 2000`, not `sleep`. Don't start another
browser or Playwright's Chromium: use this one.

## What survives what

| Where | What lives there | Survives |
|---|---|---|
| `/config` (home) | your workspace, logins, Chrome profile, dotfiles, user installs | restarts and image upgrades |
| `/config/workspace/<you>` | your working folder | restarts and image upgrades |
| `/config/scratch` | heavy throwaway work: clones, builds, `node_modules`, venvs | restarts and upgrades (clean it up yourself) |
| `/cache` | npm, uv and pip download caches | until someone wipes it; never keep anything there |
| igor's folders (your agent folder, shared, files) | memory, AGENTS.md, files for the owner | everything; they live on the owner's Mac, same path |
| `/run/igor`, `/tmp` | session bookkeeping, temp files | `/run/igor` empties on restart; clear `/tmp` yourself |
| everything else (`/usr`, `/opt`, `/etc`) | the image | **replaced on every upgrade** (apt packages excepted, see below) |

Files the owner should see or receive go in igor's `files` folder, not in `/config`.

## Installing things

Most things are already here: check with `command -v` first.

- **One-off use:** `uvx tool`, `npx pkg`, `pnpm dlx pkg`, `uv run --with lib script.py`, or a venv in
  `/config/scratch`. Nothing lasting changes. (`python -m pip install` on the system Python refuses, by
  design.)
- **A tool to keep:** `uv tool install x`, `npm i -g x`, `pipx install x`. These go to
  `/config/.local` and survive upgrades. They also come first on `PATH`, so a copy of a tool the image
  already has (a newer yt-dlp, pnpm, …) hides the image's one for good, across upgrades: remove yours
  once the image catches up. `claude` and `codex` stay igor's pinned ones whatever you install. Python libraries for a project: a venv (`uv venv`) in the
  project, not `pip install` on the system Python (it refuses, by design).
- **A system package:** `sudo apt-get install -y x`. It is recorded in
  `/config/.igor/apt-packages.txt` by itself (don't edit that file) and reinstalled in the background
  after an image upgrade (log: `/config/.igor/apt-reinstall.log`).
- Go, Rust and Java aren't baked: install them into `/config` (`CARGO_HOME=/config/.cargo`,
  `GOPATH=/config/go` are already set).

## Processes that must outlive your turn

Your command runs inside your session, and the session's processes stop when it ends. For a server
or anything long-running, detach it completely and log to a file:

```
setsid nohup python3 -m http.server 8000 > /tmp/server.log 2>&1 &
```

Never rely on a harness "background task" for that. Detached processes keep running until the
computer restarts; stop them yourself when you are done (`pkill -f …`), and don't leave stray ones.

## Good to know

- **File watching:** igor's folders are shared from the owner's Mac, and edits made on the Mac don't
  fire inotify events in here. Watchers (`--watch`, dev servers' hot reload) only see changes made
  inside the computer.
- Heavy builds and big dependency trees are much faster in `/config/scratch` or your workspace than in
  igor's shared folders.
- `DISPLAY=:1` is set, so GUI apps open on the screen the owner sees.
- **The owner's terminal** is the tmux session `owner` (the Computer page's Terminal tab). When they
  ask you to look at it, read it with `tmux capture-pane -t owner -p` (add `-S -200` for scrollback);
  don't type into it unless they ask.

## Takeovers

When you need the owner to do something themselves (a captcha, a login, 2FA, a payment), ask igor for
a takeover. While it is open the owner is using the screen: don't touch the browser, the mouse or the
keyboard. `browser` refuses until they hand the computer back.
