# igor

Personal assistants that live on your Mac, with a computer of their own.

You chat with them in an app, in your browser or from your phone, like texting a capable friend. They
read your mail, keep your calendar, find things in your files and passwords, and use their own Linux
desktop with Chrome for everything else: booking forms, shops, portals. They do the reversible things on their own, ask
before anything that costs money or can't be undone, and only message you when there's something
worth saying.

![Setting up a new assistant by chatting with it](docs/images/setup-chat.png)

Everything is kept on your Mac: conversations, memory, settings. The thinking is done by Claude or
ChatGPT, through the plan you already have, so what an assistant works on is sent there.

> **Early days.** igor is pre-release, macOS only, and changes quickly. Expect rough edges. Built-in
> mail and calendar are Proton only for now.

- [Requirements](#requirements)
- [Install](#install)
- [First run](#first-run)
- [It keeps running](#it-keeps-running)
- [In the terminal](#in-the-terminal)
- [Connect your stuff](#connect-your-stuff)
- [Use it from your phone](#use-it-from-your-phone-optional)
- [Matrix](#matrix-optional)
- [Updating](#updating) · [Uninstalling](#uninstalling) · [Troubleshooting](#troubleshooting)
- [Development](#development)

## Requirements

- **A Mac** with Apple silicon (M1 or newer) and macOS 13.5 (Ventura) or newer. On an Intel Mac,
  [run it from source](#from-source).
- **Memory:** 16 GB recommended, 8 GB minimum. The computer's VM takes half your RAM (up to 16 GB).
- **Disk:** about 20 GB free. The computer's image is a ~2.4 GB download and ~9 GB on disk; the VM
  disk grows as the assistants use it (up to 100 GB).
- **A Claude plan** (Pro or Max). ChatGPT (Plus or Pro) works too, per assistant.

## Install

Download the [latest release](https://github.com/DaniGuardiola/igor/releases/latest), drag igor to Applications
and open it. Or with [Homebrew](https://brew.sh):

```sh
brew install --cask daniguardiola/tap/igor
```

There's nothing else to install. It keeps itself up to date.

### From source

Instead of the app, to change igor or on an Intel Mac. You need [Bun](https://bun.sh) 1.4.5 or newer, and Colima
with the Docker CLI (igor creates and runs its own VM; you don't need Docker Desktop):

```sh
brew install bun colima docker
```

Clone it somewhere it can stay: igor runs from this folder.

```sh
git clone https://github.com/DaniGuardiola/igor.git
cd igor
bun install
bun run build
bun igor start
bun igor open
```

Where this page says `igor …`, it is `bun igor …` in that folder. (`bun start` runs igor in the terminal
instead of the background.)

## First run

1. **Pick a brain and sign in.** Claude is recommended. The sign-in happens inside the assistants' own
   computer, which igor sets up first: a few minutes on a fast connection (it's a ~2.4 GB download),
   with the progress on screen. Then press **Sign in to Claude**, open the link, sign in, and paste the
   code back. (Claude's page says to paste it into Claude Code: that's the Claude in igor's computer.)
2. **Chat your first assistant into shape.** It greets you, asks your name, and settles its own
   name, purpose and picture with you. A profile panel next to the chat fills in as you talk; edit
   it directly if you prefer. Press **Done** when you're happy.

From then on, each assistant has one conversation. Write like you'd text a person: "remind me at 9
to call the dentist", "what's on tomorrow", "find the boiler warranty". More in
[docs/using-igor.md](docs/using-igor.md).

The **Computer** page shows the assistants' desktop live (click and type in it any time), a terminal,
their files, and the computer's health.

![The Computer page: the assistants' desktop, with Terminal, Files and Health tabs](docs/images/computer.jpg)

## It keeps running

igor works in the background from the moment you first open it, and starts again when you log in: reminders,
and anything your assistants keep an eye on, don't need a window. Closing the window, or quitting the app,
changes nothing for them.

To stop igor, with the assistants' computer, choose **Stop igor** from its menu bar icon or run `igor stop`.
**Settings** has a switch for starting at login.

It also works in your browser: choose **Open in browser** from the menu bar icon, or run
`igor open --browser`. igor only listens on your Mac, and only answers browsers that were opened that way.

## In the terminal

The `igor` command comes with Homebrew's igor. If you downloaded the app, **Settings** has a button that adds it.

```sh
igor ask "what's on tomorrow?"        # asks your first assistant; igor ask juniper "…" asks that one
git diff | igor ask "anything odd here?"
igor status                           # also: assistants, computer, logs -f
igor computer shell                   # a shell in the assistants' computer
igor help
```

When an assistant needs your OK for something, it asks right there. `--json` gives scripts something to read.
It works over SSH, too.

## Connect your stuff

Everything's optional, and off until you turn it on in **Connectors**. The ones igor already finds on
your Mac are marked; turn on any other and it says what's missing. Details for each one:
[docs/connectors.md](docs/connectors.md). Not on Proton? Add an MCP server for your mail or calendar as
your own connector.

| Connector | What it needs |
|---|---|
| Proton Mail | [Proton Mail Bridge](https://proton.me/mail/bridge) running (paid Proton plans); paste its login and certificate |
| Proton Calendar | [proton-cal](https://github.com/cheeseandcereal/proton-cal) (unofficial) in `~/.local/bin`, then `proton-cal login` |
| Proton Drive | [proton-drive CLI](https://proton.me/download/drive/cli/index.html) in `~/.local/bin`, then `proton-drive auth login` |
| Proton Pass | [pass-cli](https://protonpass.github.io/pass-cli/), then `pass-cli login`; **Set up** fetches the rest |
| Beeper | [Beeper Desktop](https://www.beeper.com/download) with MCP on; paste an access token |
| Your own | Any MCP server, from npm, as a command or a URL: **Add connector** |

**Voice notes** become text with a [Groq](https://console.groq.com/keys) API key:

```sh
printf '%s' 'YOUR_GROQ_KEY' > ~/.igor/secrets/groq-key && chmod 600 ~/.igor/secrets/groq-key
```

## Use it from your phone (optional)

igor is local-only until you put it behind a [Cloudflare Tunnel](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/)
and [Cloudflare Access](https://developers.cloudflare.com/cloudflare-one/policies/access/). You need
a domain on Cloudflare. Below, replace `example.com` with yours.

1. **Tunnel.** Install `cloudflared` and create a tunnel with two hostnames, both pointing at igor:

   ```sh
   brew install cloudflared
   cloudflared tunnel login
   cloudflared tunnel create igor
   cloudflared tunnel route dns igor igor.example.com
   cloudflared tunnel route dns igor igor-computer.example.com
   ```

   In `~/.cloudflared/config.yml`:

   ```yaml
   tunnel: igor
   credentials-file: /Users/YOU/.cloudflared/TUNNEL_ID.json
   ingress:
     - hostname: igor.example.com
       service: http://127.0.0.1:7420
     - hostname: igor-computer.example.com
       service: http://127.0.0.1:7420
     - service: http_status:404
   ```

   (**Settings → Web access** says igor's address for `service`, if yours isn't on port 7420.) Run it with
   `cloudflared tunnel run igor`, or keep it running as its own service.
2. **Access.** In Cloudflare Zero Trust, add a self-hosted application covering both hostnames,
   with a policy that allows only your email. Copy its **Application Audience (AUD) tag**.
3. **Tell igor.** In **Settings → Web access**, press **Set up** and fill in igor's address, your Access team
   domain, the audience tag, and the address for the computer's screen. igor checks them and says what is
   missing. Then open `https://igor.example.com` on your phone. Add it to your home screen for an app-like feel.

The second hostname serves the computer's screen on its own origin, so nothing running in the
computer can act as the app.

## Matrix (optional)

Chat with your assistants from Element, Beeper or any Matrix app, in the same conversation as the
web app.

1. Make a Matrix account for each assistant (for example on matrix.org). Not your own account.
2. In **Settings → Matrix**, enter your own Matrix ID (it needs your name, under **You**), then add the assistant's account with its
   username and password. igor sets up encryption and keeps the session, not the password.
3. In the assistant's settings, pick that account under **Matrix**. It invites you to an encrypted
   chat; accept it in your Matrix app.

## Updating

The app updates itself, open or not: once a day it looks for a new version, and installs it when no assistant is working.
**Check for updates** is in its menu bar icon. From source, in the `igor` folder:

```sh
git pull
bun install
bun run build
bun igor restart
```

The computer updates itself: igor downloads and tests the new image in the background and switches
over when nothing is running. To switch sooner, press **Update now** on the Computer page's Health tab
(it's there once an update is ready).

## Uninstalling

```sh
igor uninstall
```

It says exactly what goes, and asks first. Your assistants, conversations, files and settings stay in `~/.igor`;
`igor uninstall --data` puts them in the Trash, with the computer. Installed with Homebrew? Then
`brew uninstall --cask igor` does it (`--zap` takes `~/.igor`, too). From source, delete the `igor` folder
afterwards.

Without the command, throwing the app away is enough while igor runs: it notices, stops, and turns the computer off.
If you had stopped igor before, one small file stays, which looks for igor at every login and does nothing else:
delete `~/Library/LaunchAgents/boo.igor.server.plist`, too.

If you set up a tunnel, remove it with `cloudflared tunnel delete igor` and delete the Access application.

## Troubleshooting

**Something hangs or times out, at the start or later.** If you use an outbound firewall such as LuLu or
Little Snitch, look for its prompts: igor's own programs (Bun, Lima, Colima, Docker) need to reach the internet.

**The page asks for igor's key.** This browser wasn't let in yet: choose **Open in browser** from igor's menu bar
icon, or run `igor open --browser`.

**Nothing answers.** `igor status` says why, if igor knows. `igor logs` shows what happened, and `igor restart`
starts it again. The log is `~/.igor/logs/igor.log`.

**igor doesn't start at login.** Check that it is allowed in System Settings, under General, Login Items &
Extensions.

**From source: you moved the `igor` folder, or the Bun it ran on.** Run `bun igor start` in the folder.

**Port 7420 is taken.** In the background, igor takes a free one by itself. To choose it, set one in
`~/.igor/settings.json`, such as `"port": 7421` (create the file with `{ "port": 7421 }` if it isn't there),
and start igor again. The computer's screen uses port
7430; to change that one, add `"viewPort": 7432` inside `"computer"`.

**"Docker and Colima are not installed on this Mac."** (From source.) Run `brew install colima docker`. igor looks
for them in `/opt/homebrew/bin` and `/usr/local/bin`.

**The assistants' computer doesn't start.** `igor logs` has what its virtual machine said. From source, or with Colima
installed, run `COLIMA_HOME=~/.igor/vm colima start igor` in Terminal to see
the full error. (igor's VM is in its own folder, apart from any Colima of yours.) If it is broken,
`COLIMA_HOME=~/.igor/vm colima delete igor --data --force` deletes the computer with everything on it, and
igor makes a fresh one when it restarts.

**The computer is being built on this Mac.** (From source.) The prebuilt image couldn't be downloaded (or isn't
published yet right after a change), so igor builds it: about an hour, once.

## Development

```sh
bun install
bun dev             # server (watch) + Vite on http://localhost:5173
bun run check       # everything a pull request is checked for: the four below
bun run test        # *.test.ts next to the code (not `bun test`, which runs them all in one process)
bun run typecheck   # tsc
bun run lint        # oxlint
bun run format      # oxfmt, writes the files
```

Run `bun igor open` once to give your browser the key, then use port 5173.

Already using igor on this Mac? Stop it first (`igor stop`). `bun dev` uses the same port, data and
computer, and `IGOR_HOME` alone only changes the data folder. To work on the server without a computer or accounts, run it with a fake brain:
`bun src/server/dev-core.ts` (port 7421, data in `~/.igor-dev-core`).

To work on the UI without a server, computer or accounts, run the mock API and point Vite at it:

```sh
bun src/web/dev/mock-server.ts                    # mock API on :7499
IGOR_API=http://127.0.0.1:7499 bun dev:web        # then open http://localhost:5173
```

`MOCK_SCENARIO=onboarding` starts it as a fresh install. Where things live: `src/server` (one folder
per module, wired in `main.ts`), `src/web` (React app), `src/cli` (the `igor` command), `src/service`
(igor in the background), `src/shared` (types, and the client for the API), `macos/` (the app),
`prompts/` (what the assistants are told), `computer/` (the computer's image). The design is in
[docs/architecture.md](docs/architecture.md), and how a version is released in
[docs/releasing.md](docs/releasing.md).

## License

[MIT](LICENSE) © 2026 Dani Guardiola. Third-party notices: [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
