<div align="center">
  <img src="docs/images/icon.png" width="112" alt="">
  <h1>igor</h1>
  <p><strong>Personal assistants that live on your Mac, with a computer of their own.</strong></p>
  <p>
    <a href="https://github.com/DaniGuardiola/igor/releases/latest/download/igor.dmg"><strong>Download for Mac</strong></a>
    &nbsp;·&nbsp; <a href="docs/using-igor.md">Guide</a>
    &nbsp;·&nbsp; <a href="CHANGELOG.md">What's new</a>
  </p>
</div>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/chat-dark.webp">
  <img src="docs/images/chat-light.webp" alt="igor's window: an assistant found a train and asks before it deletes an event">
</picture>

Talk to them like you'd text a capable friend: "remind me at 9 to call the dentist", "find the boiler warranty",
"tell me when the landlord answers".

- **They get things done.** They read your mail, keep your calendar, find things in your files, and use their own Linux
  desktop with Chrome for the rest: booking forms, shops, portals.
- **They ask when it matters.** Reversible things they just do. Before anything that costs money or can't be undone, they
  check with you.
- **They work while you don't look.** Reminders, errands and the things they keep an eye on go on in the background. You
  hear from them when there's something worth saying.
- **They're yours.** Conversations, memory and settings stay on your Mac. The thinking is done by Claude or ChatGPT,
  through the plan you already have, so what an assistant works on is sent there.

> igor is young: it changes quickly and has rough edges. Built-in mail and calendar are Proton only for now; for others,
> [add a connector](#connect-your-stuff).

## Install

[**Download igor**](https://github.com/DaniGuardiola/igor/releases/latest/download/igor.dmg), drag it to Applications and open
it. Or with [Homebrew](https://brew.sh):

```sh
brew install --cask daniguardiola/tap/igor
```

There's nothing else to install. You need:

- a Mac with Apple silicon (M1 or newer) and macOS 13.5 or newer, ideally with 16 GB of memory (the assistants' computer
  takes half of it, at most 16 GB), and 20 GB of free disk space;
- a Claude plan (Pro or Max) or a ChatGPT plan (Plus or Pro).

An Intel Mac can [run igor from source](docs/development.md#run-it-from-source).

## First run

1. **Press Set up igor on this Mac.** Nothing starts or downloads before that. Is your igor on another Mac already? Then
   choose the other button, and [this app is its window](docs/using-igor.md#an-igor-that-runs-somewhere-else).
2. **igor sets up the assistants' computer** by itself, with the progress on screen. It downloads 2.4 GB: a few
   minutes on a good connection, and only this once.
3. **Sign in to Claude or ChatGPT.** Press **Sign in to Claude**, open the link, and paste the code from that page back into
   igor. (The page says to paste it into Claude Code: that's the Claude in igor's computer.)
4. **Say hello.** Your first assistant asks your name, and you settle its name, its job and its picture together. Press
   **Done** when you like it.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/setup-dark.webp">
  <img src="docs/images/setup-light.webp" alt="Setting up an assistant by chatting with it, with its profile next to the chat">
</picture>

From then on, just write to it. What else it can do is in the [guide](docs/using-igor.md).

## Connect your stuff

Everything is off until you turn it on in **Connectors**. One that igor finds ready on your Mac is marked; any other says what
it needs once it's on.

| | What it needs |
|---|---|
| **Proton Mail** | [Proton Mail Bridge](https://proton.me/mail/bridge), which comes with Proton's paid plans |
| **Proton Calendar, Drive and Pass** | A small program for the Terminal, for each of them |
| **Beeper** (WhatsApp, Signal, Telegram, …) | [Beeper Desktop](https://www.beeper.com/download) |
| **Anything else** | An [MCP](https://modelcontextprotocol.io) server: the name of an npm package, a command or a URL |

The steps for each are in [docs/connectors.md](docs/connectors.md), and those for voice notes, too.

## Ways in

igor runs in the background once you set it up, and starts again when you log in. Close the window or quit the
app, and your assistants go on working, as long as the Mac is on and awake. To stop them and their computer, choose
**Stop igor** from the menu bar icon or the igor menu.

**The app.** ⌘K goes anywhere, and the menu bar icon says what igor is doing. As long as the icon is there, a notification
tells you when an assistant needs your OK or writes to you by itself. **Computer** shows the assistants' desktop: watch them,
or click and type in it yourself.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/computer-dark.webp">
  <img src="docs/images/computer-light.webp" alt="The assistants' desktop, live in igor's window">
</picture>

**Your browser.** Choose **Open in browser** from the menu bar icon. igor only answers on your Mac, and only browsers that
were opened this way.

**Your phone.** Give igor a web address of its own behind a Cloudflare sign-in, or chat with your assistants in a Matrix app
like Element or Beeper: [docs/phone.md](docs/phone.md).

**The terminal.** The `igor` command comes with Homebrew's igor. If you downloaded the app, press **Add command** in Settings.

```sh
igor ask "what's on tomorrow?"
git diff | igor ask "anything odd here?"
igor status
igor help
```

**A Mac without a screen.** igor works over SSH, too. Connect like this, and igor can be opened in the browser in front of you:

```sh
ssh -L 7420:localhost:7420 -L 7430:localhost:7430 your-mac
```

Then, on that Mac:

```sh
brew install --cask daniguardiola/tap/igor
igor start
igor open    # prints a link for your own browser
```

The igor app on your own Mac can be its window, too: press **Use an igor that runs somewhere else** there, and paste that link.

igor starts when its user logs in on that Mac, so turn on automatic login there (System Settings, Users & Groups), or run
`igor start` again after a restart.

## Updating

igor updates itself, open or not, when no assistant is working. To look for a new version now, choose **Check for updates**
from the menu bar icon. The assistants' computer is kept up to date, too; its files, sign-ins and programs stay.

## Uninstalling

```sh
igor uninstall
```

It says exactly what goes, and asks first. Your assistants, their conversations and files stay in `~/.igor` in case you come
back; `igor uninstall --data` puts them in the Trash as well. With Homebrew, run `brew uninstall --cask igor` instead
(`--zap` takes `~/.igor`, too).

If you never added the command, it is there all the same, inside the app:

```sh
/Applications/igor.app/Contents/Resources/igor/bin/igor uninstall
```

Or do it by hand: quit igor, drag it to the Trash, and delete `~/.igor` if you want nothing to stay. igor, which still runs in
the background, notices and turns the computer off. (If you had stopped it before, also delete
`~/Library/LaunchAgents/boo.igor.server.plist`.)

## Troubleshooting

**Something hangs or can't connect.** If you use a firewall like LuLu or Little Snitch, look for its questions. igor's own
programs (Bun, Lima, Colima and Docker) have to reach the internet.

**igor can't start, or doesn't answer.** The window says why when igor knows. **Show Logs in Finder**, in the Help menu, has
the rest. In a terminal that is `igor status`, `igor logs` and `igor restart`.

**igor doesn't start at login.** Allow it in System Settings, under General, Login Items & Extensions, and check **Start at
login** in igor's Settings.

**A browser says "Open igor with its key".** It wasn't let in yet: choose **Open in browser** from the menu bar icon.

**The assistants' computer is broken.** You can give them a new one. What they know stays; the programs, files and sign-ins
on the old computer don't. Stop igor, move the folder `~/.igor/vm` to the Trash, and start igor again.

Something else? [Open an issue](https://github.com/DaniGuardiola/igor/issues).

## More

- [Using igor](docs/using-igor.md): talking, reminders, memory, what they do on their own and what they ask
- [Connectors](docs/connectors.md) and [igor on your phone](docs/phone.md)
- [Development](docs/development.md): run it from source and change it · [Architecture](docs/architecture.md) ·
  [Releasing](docs/releasing.md)

[MIT](LICENSE) © 2026 Dani Guardiola. [Third-party notices](THIRD_PARTY_NOTICES.md).
