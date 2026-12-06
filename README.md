# igor

Personal assistants that run on your Mac. They talk to you in a web app, work across your
mail, calendar, chats, files and passwords, and have a computer of their own for everything
else. They do the reversible things on their own, ask before anything that costs money or
can't be undone, and only speak up when there's something worth saying.

> **Early days.** igor is pre-release software and runs on **macOS only**. Expect rough edges,
> missing setup steps and breaking changes between versions.

## How it runs

- **One process.** A single Node 24 server on the Mac does everything: the assistants, the
  connectors, reminders, the web app and the computer. It runs as the launchd agent
  `boo.igor.server`, listens on `127.0.0.1:7420` only, and keeps its data in `~/.igor` (SQLite
  for conversations and schedules, plain markdown for instructions and memory).
- **The web app.** Served by the same process on your Mac. To reach it from other devices,
  put it behind a Cloudflare Tunnel and Cloudflare Access yourself (optional, see
  [Remote access](docs/architecture.md#remote-access-optional)). Each assistant has one
  conversation, plus a list of the background work it did.
- **Matrix.** Chatting with your assistants from a Matrix app is coming soon; there's no way
  to set up a Matrix bot yet.
- **The computer.** A persistent Linux desktop in Docker (Colima profile `igor`) with Chrome
  signed in to your accounts. The assistants drive it themselves; when a captcha or a 2FA
  prompt needs a human, they send a link and you take over in the browser.
- **Brains.** Claude (Claude Code) by default, or ChatGPT (Codex), per assistant. Both run
  inside the computer, so the assistant works there directly: shell, files, browser. No fallback between them: if one is signed out or out
  of quota, igor pauses and says so once.
- **Connectors.** Proton Mail, Calendar, Drive and Pass, Beeper, Enable Banking (read-only) and
  Google Find Hub, each as an MCP server on the Mac, started when needed.

The whole design is in [docs/architecture.md](docs/architecture.md); how to use it day to day is
in [docs/using-igor.md](docs/using-igor.md).

## What you need

igor runs on a Mac. The first three are required; everything else is only needed for the
connector or feature it powers, and you can add it later.

- **Node 24 and pnpm.** For example `brew install node@24`, then `corepack enable` for pnpm.
- **Colima and Docker** for the assistants' computer: `brew install colima docker`. igor starts
  the Colima profile `igor` and builds the computer's image from `computer/` the first time it
  needs it (a one-off build that takes a while).
- **A Claude subscription.** Claude Code comes with the computer; sign it in from igor's
  Settings page ("Sign in to Claude", a link plus a code to paste back).
- **A ChatGPT plan** (optional), to give an assistant ChatGPT as its brain. Codex comes with the
  computer; sign it in from igor's Settings page (a phone is enough).
- **Proton Mail Bridge** for Proton Mail: install [Bridge](https://proton.me/mail/bridge), sign
  in, and copy the login it shows into the Proton Mail connector's settings.
- **proton-cal** for Proton Calendar, an unofficial CLI:
  [github.com/cheeseandcereal/proton-cal](https://github.com/cheeseandcereal/proton-cal). Put it
  in `~/.local/bin` and run `proton-cal login` once.
- **proton-drive** for Proton Drive, Proton's
  [Drive CLI](https://proton.me/download/drive/cli/index.html). Put it in `~/.local/bin` and run
  `proton-drive auth login` once.
- **pass-cli** for Proton Pass, Proton's [Pass CLI](https://protonpass.github.io/pass-cli/). Run
  `pass-cli login` once; the connector's Set up button downloads the rest.
- **Beeper Desktop** for your chats: install [Beeper](https://www.beeper.com/download), turn on
  MCP under Settings → Developers, and paste an access token into the Beeper connector's settings.
- **An Enable Banking app** for read-only bank access: register one at
  [enablebanking.com](https://enablebanking.com/). Linking banks can't be done from igor yet.
- **Google Find Hub** needs Python 3.10 or newer; the connector's Set up button downloads the
  open-source client it uses. Signing in to Google can't be done from igor yet.
- **A Groq API key** (optional) to turn voice notes into text: save it in
  `~/.igor/secrets/groq-key` (readable only by you, `chmod 600`).
- **cloudflared and Cloudflare Access** (optional) to reach igor from your phone; see
  [Remote access](docs/architecture.md#remote-access-optional).

## Install

```sh
git clone https://github.com/DaniGuardiola/igor.git
cd igor
pnpm install
pnpm build
node --import tsx scripts/service.ts install
```

Then open it in your browser on the Mac. The first visit needs the local key igor created, which
it keeps in a cookie afterwards:

```sh
open "http://localhost:7420/?key=$(cat ~/.igor/secrets/local-key)"
```

On first run igor knows nothing about you: pick a brain, then chat with your new assistant. It
asks your name and settles its own name, purpose and picture with you while a profile panel beside
the chat fills in (or fill the panel yourself and tap Done). Connectors are turned on and set up from the app, each one when you're ready.

## Develop

```sh
pnpm install
pnpm dev            # server (watch) + Vite dev server
pnpm test           # node:test, *.test.ts next to the code
pnpm typecheck
```

`src/server` is the server (one folder per module, wired in `main.ts`), `src/web` the web app,
`src/shared` the types both use, `prompts/` what the assistants are told, `computer/` the
computer's image. Use a scratch home to try things without touching the real one:
`IGOR_HOME=/tmp/igor-dev pnpm dev`.

## Run it as a service

```sh
pnpm build
node --import tsx scripts/service.ts install    # start now and at every login
node --import tsx scripts/service.ts restart    # after pulling changes
node --import tsx scripts/service.ts status
node --import tsx scripts/service.ts uninstall
```

Logs are in `~/.igor/logs/` (`igor.log`, `server.log`). On first run igor knows
nothing about you: onboarding asks your name and helps you create your first assistant.

### The computer's image

The computer runs `igor-computer:<sha12>`, a hash of `computer/`. igor downloads it prebuilt from
`ghcr.io/daniguardiola/igor-computer` (published by `.github/workflows/computer-image.yml` after
each change; right after a push igor waits up to 3 hours for it), tests it, and only then switches
the computer over, when it is idle. If it can't be downloaded, igor builds it on the Mac instead
(about an hour, ~7 GB).

A fork that changes `computer/` publishes its own images with the same workflow: make the package
public once (Packages > igor-computer > Package settings > Change visibility; a package pushed from
a private repository starts private) and point igor at it with `computer.imageRepo` in
`~/.igor/settings.json`, e.g. `"computer": { "imageRepo": "ghcr.io/<you>/igor-computer" }`.

## License

[MIT](LICENSE) © 2026 Dani Guardiola
