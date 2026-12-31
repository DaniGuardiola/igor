# Third-party notices

igor is released under the MIT license (see `LICENSE`). It builds on other people's work, listed
here. This repository contains no GPL-licensed code: the GPL projects below are downloaded from
their own repositories, onto your Mac, only when you connect what uses them.

## Downloaded when you connect something

These are not part of igor and are not included in this repository. Each one is fetched
from its maker when you press **Connect**, and stays under its own license.

| Project | Used by | License | Source |
|---|---|---|---|
| proton-pass-community-mcp 2.0.0 (commit `de1bb7ba4a20dc9495bfd6dc7f5bf987cd49cab1`) | Proton Pass plugin | GPL-3.0-or-later | https://github.com/hesreallyhim/proton-pass-community-mcp |
| Proton Pass CLI 2.8.1 | Proton Pass plugin | GPL-3.0-or-later | https://github.com/protonpass/pass-cli |
| proton-cal 0.1.3 | Proton Calendar plugin | Unlicense | https://github.com/cheeseandcereal/proton-cal |
| Proton Drive CLI (the newest) | Proton Drive plugin | MIT | https://github.com/ProtonDriveApps/sdk |
| GoogleFindMyTools (commit `660be5395702ff7f1a6174f4ec4c865a57c7b527`) | Find Hub plugin | GPL-3.0 | https://github.com/leonboe1/GoogleFindMyTools |

Connecting Proton Pass also installs that project's own npm dependencies from its lockfile. Connecting
Find Hub installs the Python packages pinned in
`plugins/findhub/findhub-helper/requirements.txt` from PyPI into a private virtual
environment, and signing in gets the ChromeDriver that fits the owner's Chrome from Google. Each of those
keeps its own license.

## Downloaded when you turn on calls

**Settings → Calls** downloads what hears and speaks. None of it is part of igor or included in this repository.

| Project | For | License | Source |
|---|---|---|---|
| Parakeet Unified EN 0.6B by NVIDIA, converted by Handy | Speech to text | NVIDIA Open Model License | https://huggingface.co/handy-computer/parakeet-unified-en-0.6b-gguf |
| transcribe.cpp | Runs Parakeet and Silero | MIT | https://www.npmjs.com/package/transcribe-cpp |
| Koffi | Calls native libraries from JavaScript | MIT | https://koffi.dev |
| Silero VAD, converted by Handy | Notices when somebody speaks | MIT | https://github.com/snakers4/silero-vad |
| Pocket TTS by Kyutai | Text to speech | MIT; its weights CC BY 4.0 | https://huggingface.co/kyutai/pocket-tts |
| Its voices, by Alba MacKenna (Albert in igor) and from the VCTK corpus | The voices to choose from | CC BY 4.0 | https://huggingface.co/kyutai/tts-voices |

igor offers only voices whose license allows any use, and shows these credits where the voices are chosen.

## Logos

The logos in `plugins/*/icon.svg` and `public/matrix.svg` are trademarks of their owners (Proton, Automattic for Beeper, Google, Todoist, Notion, Linear, TickTick,
GitHub, the Open Home Foundation for Home Assistant, Kiwi.com, Airtable, Atlassian, Canva, ClickUp, Evernote, Fastmail, Granola,
Raindrop.io, T3 Tools for T3 Code, The Matrix.org Foundation) and are there only to show what igor connects to. igor isn't made or endorsed by any of them. The files come from:

- [dashboard-icons](https://github.com/homarr-labs/dashboard-icons) (Apache-2.0): Proton's products, Find Hub, Google Calendar, Google
  Drive, Todoist, Notion, GitHub, Home Assistant, Airtable, Atlassian, ClickUp, Evernote and Fastmail.
- [svgl](https://github.com/pheralb/svgl) (MIT): Linear, Canva, Granola and Raindrop.io.
- [Simple Icons](https://github.com/simple-icons/simple-icons) (CC0): TickTick and Matrix.
- [Wikimedia Commons](https://commons.wikimedia.org/wiki/File:Kiwi.com_logo.svg) (public domain): Kiwi.com, with the K drawn after its symbol.
- Beeper's is from its website, and T3 Code's from [its source](https://github.com/pingdotgg/t3code).

Some have a square behind them, other colours or a tighter frame, so that they can be seen on light and dark.

## The computer image

`computer/Dockerfile` builds igor's computer on top of the
[linuxserver.io webtop](https://github.com/linuxserver/docker-webtop) image
(`lscr.io/linuxserver/webtop`, GPL-3.0). The image is pulled when you build it and is not included
in this repository. The build also installs Debian packages, Google Chrome (or Debian's Chromium),
Node.js from NodeSource and [agent-browser](https://www.npmjs.com/package/agent-browser)
(Apache-2.0), each under its own license.

## npm packages

igor's dependencies are installed from npm (see `package.json` and `bun.lock`) and keep their
own licenses. The ones bundled into the web app when it is built include React (MIT), TanStack
Query and Router (MIT), Base UI (MIT), lucide-react (ISC), Streamdown (Apache-2.0), Motion (MIT),
sonner (MIT), cmdk (MIT), qrcode-generator (MIT), clsx (MIT), class-variance-authority (Apache-2.0) and tailwind-merge
(MIT).

Code is coloured with [Shiki](https://shiki.style) (MIT). Its language grammars come from many projects with licences of
their own: the web app has only the ones listed in `src/web/lib/shiki.ts`, none of them GPL, and the app's
`THIRD-PARTY-NOTICES` has the licence of each.

The server includes [web-push](https://github.com/web-push-libs/web-push) 4.0.0, unchanged, under the Mozilla Public License 2.0; that is
where its source is.

The web app also bundles the Inter and Geist Mono variable fonts through Fontsource, under the SIL
Open Font License 1.1.

`patches/fake-indexeddb@6.2.5.patch` changes fake-indexeddb (Apache-2.0); the patch is applied to
the installed package by `bun install`.

## The Android app

Besides npm packages it includes [UnifiedPush's](https://codeberg.org/UnifiedPush) connector and embedded FCM distributor (Apache-2.0) and
[AndroidSVG](https://github.com/BigBadaboom/androidsvg) (Apache-2.0), and the Inter and Geist Mono fonts (OFL-1.1). The APK's
`assets/THIRD-PARTY-NOTICES` has the licence of each package and library in it. Google's library for its code scanner is under
[its own terms](https://developers.google.com/ml-kit/terms).
