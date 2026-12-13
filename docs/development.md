# Development

- [Run it from source](#run-it-from-source)
- [Change it](#change-it)
- [Build the app](#build-the-app)
- [Try it next to your own igor](#try-it-next-to-your-own-igor)
- [Where things are](#where-things-are)

## Run it from source

To change igor, or to use it on an Intel Mac. If you only want to use it, [get the app](../README.md#install).

You need [Bun](https://bun.sh) 1.4.5 or newer, and [Colima](https://github.com/abiosoft/colima) with the Docker CLI. (igor makes
a virtual machine of its own with them, apart from any you have. You don't need Docker Desktop.)

```sh
brew install bun colima docker
```

Clone it to a folder where it can stay, because igor runs from there:

```sh
git clone https://github.com/DaniGuardiola/igor.git
cd igor
bun install
bun run build
bun igor start
bun igor open
```

It is then the same as the app, in your browser: it runs in the background and starts when you log in. Where the docs say
`igor …`, it is `bun igor …` in that folder. `bun start` runs igor in the terminal instead.

To update it:

```sh
git pull
bun install
bun run build
bun igor restart
```

To remove it, run `bun igor uninstall` and delete the folder.

**If something's off:**

- **You moved the folder, or the Bun it ran on.** Run `bun igor start` in the folder.
- **"Docker and Colima are not installed on this Mac."** Run `brew install colima docker`. igor looks for them in
  `/opt/homebrew/bin` and `/usr/local/bin`.
- **The computer is being built on your Mac.** Its ready-made image couldn't be downloaded, or isn't published yet right after
  a change, so igor builds it. That takes about an hour, once.
- **The computer doesn't start.** `COLIMA_HOME=~/.igor/vm colima start igor` shows the whole error.

## Change it

```sh
bun dev             # the server, restarted on changes, and the web app on http://localhost:5173
bun run check       # everything a pull request is checked for: the four below
bun run test        # the *.test.ts next to the code (not `bun test`, which runs them all in one process)
bun run typecheck   # tsc
bun run lint        # oxlint
bun run format      # oxfmt, which writes the files (check only looks)
```

Run `bun igor open` once to give your browser the key, then use port 5173.

`bun dev` uses the same port, data and computer as the igor you use yourself, so stop that one first (`igor stop`).

You rarely need the whole thing:

- **The web app**, without a server, computer or accounts, on a mock of the API:

  ```sh
  bun src/web/dev/mock-server.ts                # the mock, on port 7499
  IGOR_API=http://127.0.0.1:7499 bun dev:web    # then open http://localhost:5173
  ```

  What it answers is in `src/web/dev/mock/`, a file for each kind of thing. It can also make things happen: an assistant asks
  for an OK, igor can’t be reached for a while. The top of `mock-server.ts` lists them.
  `MOCK_SCENARIO=onboarding` starts it as a fresh install. The Mac app's first page is at
  http://localhost:5173/welcome.html, with a stand-in for the app (`src/web/dev/fake-shell.ts` says what it can pretend).
- **The server**, without a computer or accounts, with a brain that only pretends: `bun src/server/dev-core.ts` (port 7421,
  its data in `~/.igor-dev-core`). Plugins are real there, and so are approvals and reminders: tell the assistant
  `use weather_forecast {"place": "Lisbon"}`.
- **A plugin**: `bun plugins try` is that server with the web app, in your browser. [Write a plugin](plugins.md) has the rest.

## Build the app

You need Xcode, on a Mac with Apple silicon.

```sh
bun app:server                            # build/igor: the server, with everything it needs
bash scripts/app/build-app.sh             # build/igor.app, around it
scripts/app/release-package.sh --ad-hoc   # build/release/igor.dmg
```

It is signed for your Mac only. [Releasing](releasing.md) has the rest of the way to other people's.

With `IGOR_TEST_HOME=/tmp/x`, `build-app.sh` makes a test build: to macOS another app, with that folder as igor's home and `user`
in it as the person's. It never touches your login items or /Applications.

To look at the window without a real igor, give a test build a `server.json` with the address of `bun dev:web` on the mock API,
and a `bin/igor` that prints `{"state":"running"}`.

## The phone's app

It is React Native with Expo, in `mobile`, around the same screens as the web app. You need Node, JDK 17 and Android's SDK, with `JAVA_HOME`
and `ANDROID_HOME` set.

```sh
bun install --cwd mobile
bun run mobile:check   # its types
bun run mobile:apk     # build/igor-<version>.apk
adb install -r build/igor-*.apk
```

That APK is signed with Android's test key. For one that installs over the published app, set `IGOR_ANDROID_KEYSTORE` and
`IGOR_ANDROID_KEY_PASSWORD` ([the key](releasing.md#one-time-setup)). Publish only what the release workflow built: in an APK from your Mac
are the paths of your folders.

To work on it, build the debug app once, then `bun run mobile` serves it what you change:

```sh
cd mobile
bunx expo prebuild --platform android --clean
cd android && ./gradlew :app:installDebug
```

It is another app to Android ("igor dev"), and may talk to an igor without HTTPS. From an emulator, your Mac is `10.0.2.2`.

## Try it next to your own igor

`IGOR_HOME` alone only changes the data folder. For an igor in the background that never meets yours, give it all of its own:

- `HOME`, and a short `IGOR_HOME` (macOS limits how long the path of a socket may be);
- in that home's `settings.json`: `port`, and `viewPort`, `streamPort`, `colimaProfile` and `container` inside `computer`.

`igor uninstall --data --yes`, with the same two variables, takes it away again. What every setting means is in
`src/server/config.ts`.

## Where things are

| | |
|---|---|
| `src/server` | the service, one folder per module, wired in `main.ts` |
| `src/web` | the web app (React) |
| `src/cli` | the `igor` command |
| `src/service` | igor in the background: start, stop, login |
| `src/client` | what igor's apps do, without a browser or a phone in it |
| `src/screens` | what igor's apps show, made of `@ui`: classes must work on a phone too (`portable.test.ts`) |
| `mobile` | the phone's app around those screens, with its own install: `bun install --cwd mobile`, then `bun run mobile:check` |
| `plugins`, `src/plugin` | the plugins, and what they are written against ([write one](plugins.md)) |
| `registry` | the approved versions of other people's plugins |
| `src/shared` | types, and the command's client for the API |
| `macos` | the Mac app around the web app |
| `prompts` | what the assistants are told |
| `computer` | the image of the assistants' computer |
| `scripts/app`, `packaging` | building and releasing the app |

How it all works is in [architecture.md](architecture.md).
