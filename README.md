# igor

Personal assistants that live on your Mac, with a computer of their own.

You chat with them in a web app, like texting a capable friend. They read your mail, keep your
calendar, find things in your files and passwords, and use their own Linux desktop with Chrome for
everything else: booking forms, shops, portals. They do the reversible things on their own, ask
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
- [Connect your stuff](#connect-your-stuff)
- [Use it from your phone](#use-it-from-your-phone-optional)
- [Matrix](#matrix-optional)
- [Updating](#updating) · [Uninstalling](#uninstalling) · [Troubleshooting](#troubleshooting)
- [Development](#development)

## Requirements

- **A Mac** with macOS 13.5 (Ventura) or newer. Apple silicon or Intel.
- **Memory:** 16 GB recommended, 8 GB minimum. The computer's VM takes half your RAM (up to 16 GB).
- **Disk:** about 20 GB free. The computer's image is a ~2.4 GB download and ~9 GB on disk; the VM
  disk grows as the assistants use it (up to 100 GB).
- **A Claude plan** (Pro or Max). ChatGPT (Plus or Pro) works too, per assistant.
- **[Homebrew](https://brew.sh)**, then:

  ```sh
  brew install node pnpm colima docker
  ```

  That's Node 24 or newer, pnpm, and Colima with the Docker CLI (igor creates and runs its own VM;
  you don't need Docker Desktop). Already have Node 24+? Leave `node` out.

## Install

Set aside about half an hour, most of it waiting for a download. Clone it somewhere it can stay: igor
runs from this folder.

```sh
git clone https://github.com/DaniGuardiola/igor.git
cd igor
pnpm install
pnpm build
pnpm start
```

Leave that running. When it says `igor is up`, open the app from a second Terminal tab:

```sh
open "http://localhost:7420/?key=$(cat ~/.igor/secrets/local-key)"
```

The key link signs this browser in (it's kept in a cookie). After that, plain
`http://localhost:7420` works; before that, it just says "Unauthorized". igor only listens on your Mac;
nothing is reachable from outside.

### Run it in the background

Once you're through the [first run](#first-run), stop `pnpm start` (Ctrl-C) and install igor as a login
service, so it runs all the time and restarts if it crashes. From the `igor` folder:

```sh
node --import tsx scripts/service.ts install
```

This adds a launchd agent (`~/Library/LaunchAgents/boo.igor.server.plist`). Other commands:
`status`, `restart`, `uninstall`. Logs are in `~/.igor/logs/`.

## First run

1. **The computer downloads.** igor starts setting up its Linux computer right away: it creates a
   Colima VM (`igor`), downloads the image, tests it and starts it. That takes 5–15 minutes on a
   good connection. It's ready when the Terminal running igor says `computer is running`.
2. **Pick a brain and sign in.** Wait for the computer first: the sign-in happens inside it. Claude is
   recommended. Press **Sign in to Claude**, open the link, sign in, and paste the code back. (The page
   says to paste it into Claude Code: that's the Claude inside igor's computer.) Then **Continue**.
3. **Chat your first assistant into shape.** It greets you, asks your name, and settles its own
   name, purpose and picture with you. A profile panel next to the chat fills in as you talk; edit
   it directly if you prefer. Press **Done** when you're happy.

From then on, each assistant has one conversation. Write like you'd text a person: "remind me at 9
to call the dentist", "what's on tomorrow", "find the boiler warranty". More in
[docs/using-igor.md](docs/using-igor.md).

The **Computer** page shows the assistants' desktop, a terminal, their files and the computer's health.
The live desktop (the Screen tab) only works once you've set up [remote access](#use-it-from-your-phone-optional);
the other tabs work right away.

![The Computer page: the assistants' desktop, with Terminal, Files and Health tabs](docs/images/computer.png)

## Connect your stuff

Everything's optional. Turn connectors on from **Connectors** in the app; each page says what's
missing. Details for each one: [docs/connectors.md](docs/connectors.md). Not on Proton? Add an MCP server
for your mail or calendar as your own connector.

| Connector | What it needs |
|---|---|
| Proton Mail | [Proton Mail Bridge](https://proton.me/mail/bridge) running (paid Proton plans); paste its login and certificate |
| Proton Calendar | [proton-cal](https://github.com/cheeseandcereal/proton-cal) (unofficial) in `~/.local/bin`, then `proton-cal login` |
| Proton Drive | [proton-drive CLI](https://proton.me/download/drive/cli/index.html) in `~/.local/bin`, then `proton-drive auth login` |
| Proton Pass | [pass-cli](https://protonpass.github.io/pass-cli/), then `pass-cli login`; **Set up** fetches the rest |
| Beeper | [Beeper Desktop](https://www.beeper.com/download) with MCP on; paste an access token |
| Banks | An [Enable Banking](https://enablebanking.com/) app, read-only (linking banks isn't in igor yet) |
| Find Hub | Python 3.10+; **Set up** fetches the client (Google sign-in isn't in igor yet) |
| Your own | Any MCP server, as a command or a URL: **Add connector** |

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

   Run it with `cloudflared tunnel run igor` (or keep it running as its own service).
2. **Access.** In Cloudflare Zero Trust, add a self-hosted application covering both hostnames,
   with a policy that allows only your email. Copy its **Application Audience (AUD) tag**.
3. **Tell igor.** Add these to `~/.igor/settings.json`. igor keeps its own settings there too, so merge
   them in: put the two `computer` lines inside the `computer` block that's already there.

   ```json
   {
     "publicUrl": "https://igor.example.com",
     "access": { "teamDomain": "https://YOUR-TEAM.cloudflareaccess.com", "aud": "YOUR_AUD_TAG" },
     "computer": {
       "viewHost": "igor-computer.example.com",
       "viewOrigin": "https://igor-computer.example.com"
     }
   }
   ```

   Then `node --import tsx scripts/service.ts restart`, and open `https://igor.example.com` on your
   phone. Add it to your home screen for an app-like feel.

The second hostname serves the computer's screen on its own origin, so nothing running in the
computer can act as the app. It's also what makes the **Screen** tab and "lend a hand" links work.

## Matrix (optional)

Chat with your assistants from Element, Beeper or any Matrix app, in the same conversation as the
web app.

1. Make a Matrix account for each assistant (for example on matrix.org). Not your own account.
2. In **Settings → Matrix**, enter your own Matrix ID, then add the assistant's account with its
   username and password. igor sets up encryption and keeps the session, not the password.
3. In the assistant's settings, pick that account under **Matrix**. It invites you to an encrypted
   chat; accept it in your Matrix app.

## Updating

```sh
cd igor
git pull
pnpm install
pnpm build
node --import tsx scripts/service.ts restart
```

The computer updates itself: igor downloads and tests the new image in the background and switches
over when nothing is running. To switch sooner, press **Update now** on the Computer page's Health tab
(it's there once an update is ready).

The login service remembers the exact Node it was installed with. After `brew upgrade` brings a new
Node, run `node --import tsx scripts/service.ts install` again.

## Uninstalling

From the `igor` folder:

```sh
node --import tsx scripts/service.ts uninstall   # stop igor and remove the login service
colima delete igor --data --force                # delete the VM, the computer and its data
rm -rf ~/.igor                                   # delete conversations, memory, settings, secrets
```

Then delete the `igor` folder you cloned. If you set up a tunnel, remove it with
`cloudflared tunnel delete igor` and delete the Access application.

## Troubleshooting

**The page says "Unauthorized".** Your browser doesn't have the key yet. Open the key link again:
`open "http://localhost:7420/?key=$(cat ~/.igor/secrets/local-key)"`. Use `localhost`, not
`127.0.0.1`: the cookie belongs to the address you opened.

**"Docker and Colima are not installed on this Mac."** Run `brew install colima docker`. igor looks
for them in `/opt/homebrew/bin` and `/usr/local/bin`.

**"Colima "igor" did not start".** Run `colima start igor` in Terminal to see the full error. If the VM
is broken, `colima delete igor --data --force` and restart igor; it creates a fresh one.

**Sign in to Claude "took too long", or didn't show a link in time.** The computer wasn't ready yet. Wait
until igor's log says `computer is running`, then try again. If it says `computer not ready`, the reason
is next to it.

**The Screen tab or a "lend a hand" link says "Not found".** The computer's screen is only served on
its own hostname, so it needs [remote access](#use-it-from-your-phone-optional). Without it, use the
Terminal and Files tabs.

**The computer is "building it on this Mac".** The prebuilt image couldn't be downloaded (or isn't
published yet right after a change), so igor builds it locally: about an hour, once.

**Nothing answers.** If you installed the login service, from the `igor` folder:

```sh
node --import tsx scripts/service.ts status
tail -n 100 ~/.igor/logs/server.log
node --import tsx scripts/service.ts restart
```

If it doesn't start after a Node upgrade, run `install` again (see [Updating](#updating)). If port 7420 is
taken, set another in `~/.igor/settings.json` (if there's no such file yet, create it with
`{ "port": 7421 }`), restart, and use that port in the key link.

## Development

```sh
pnpm install
pnpm dev          # server (watch) + Vite on http://localhost:5173
pnpm test         # node:test, *.test.ts next to the code
pnpm typecheck
pnpm lint
```

Sign the browser in once with the key link on port 7420 (as in [Install](#install)), then use port 5173.

Already using igor on this Mac? Stop it first (`node --import tsx scripts/service.ts uninstall`; your data
stays). `pnpm dev` uses the same port, data and computer, and `IGOR_HOME` alone only changes the data
folder. To work on the server without a computer or accounts, run it with a fake brain:
`node --import tsx src/server/dev-core.ts` (port 7421, data in `~/.igor-dev-core`).

To work on the UI without a server, computer or accounts, run the mock API and point Vite at it:

```sh
node --import tsx src/web/dev/mock-server.ts            # mock API on :7499
IGOR_API=http://127.0.0.1:7499 pnpm dev:web             # then open http://localhost:5173
```

`MOCK_SCENARIO=onboarding` starts it as a fresh install. Where things live: `src/server` (one folder
per module, wired in `main.ts`), `src/web` (React app), `src/shared` (types), `prompts/` (what the
assistants are told), `computer/` (the computer's image). The design is in
[docs/architecture.md](docs/architecture.md).

## License

[MIT](LICENSE) © 2026 Dani Guardiola. Third-party notices: [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
