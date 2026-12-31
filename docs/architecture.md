# igor — architecture

igor is a personal assistant app. One Bun process on the owner's Mac, kept running in the background,
runs everything: the assistants' brains, the plugins (mail, calendar, chats, passwords, bank, …), the scheduler,
the web app (local by default; optionally reachable from other devices, see
[Remote access](#remote-access-optional)), and the agents' computer (a persistent Linux desktop in
Docker).

## Principles

- **Boring runtime.** One process, SQLite (`node:sqlite`), plain files for things people read
  (memory, instructions). No Temporal, no queues-as-a-service. The code runs on
  [Bun](https://bun.sh) and uses Node's APIs (`node:`), so it isn't tied to it.
- **Rules live in code and tools, not the prompt.** Approvals, delivery, signs of life (👀), caps.
- **Nothing about the owner in the code.** igor knows nothing about its owner until onboarding asks:
  no name, timezone, Matrix id or assistant hard-coded anywhere. Everything the model or the owner
  reads uses the owner's profile name (fallback: "the user" for the model, "you" in the UI).
  Deployment values (public URL, Cloudflare Access team and aud, the live view's host) are empty in
  the code's defaults and set in `settings.json`.
- **igor is the app, not a persona.** UI copy never speaks as igor in the first person, and prompts
  never tell the model it is igor: each assistant is its own named agent that runs inside igor.
- **Only the assistant's tools reach the owner.** In the main chat it answers with `send_to_user`, `react` and `show_action`
  (and `say_in_call`, for work from a call), whoever started the turn, and what it sends goes everywhere they talk to it. All that
  it writes besides is a note: `role: 'note'` in the event log, `private` in the stored message, seen with **Show the work** on.
  Background runs (reminders, watches, helpers) are the same. A turn that ends with words it told nobody gets one reminder (never
  stored or shown) in the same run; its text is never sent for it. Two places have no notes, because the
  owner is reading or hearing them: a call, and a task's own chat when they write in it.
- **The runtime gives signs of life, not the model.** Typing indicator while a run is going (on
  Matrix, a 👀 reaction after ~20 s). No "on it" texts from the model. A turn that a reaction started (`quiet` in `igor.run`) shows
  nothing until it says or does something: often it ends in silence.
- **No model fallback.** If a brain is signed out or rate-limited, an owner turn stops and says why. Background work waits
  for it, with one notice per outage, and runs once it's back. No other model answers for it.
- **No leaks.** Every subprocess has an owner, an idle timeout and is killed with its process group.
  Every map keyed by thread/run is cleaned up on completion. Event logs are folded, not kept in RAM.
- **Mobile-first, calm UI.** Claude.ai-like reading column, no dashboard clutter.

## Layout

```
src/
  shared/            types used by web, server and command (domain + API); the command's client for the API
                     (client.ts); reading an event stream (sse.ts); what a thread's events mean (thread-reducer.ts)
  client/            what an app of igor's knows and does, without a browser or a phone in it: the API, queries,
                     a chat (chat.ts). What differs between apps is a `Host` (host.ts), set before anything is drawn
  screens/           what apps show, made of the parts in `@ui`, which each app has its own of
                     (the browser's: web/components/ui)
  theme.css          igor's colours, for every app
  service/           igor of this machine: in the background (launchd.ts), start/stop/state (service.ts), where the
                     running server left its address and key (local.ts), the link to the command (command.ts)
  cli/               the `igor` command
  server/
    main.ts          boot + wiring (createX(deps) for every module)
    config.ts        paths (IGOR_HOME=~/.igor), ports, settings file
    owner.ts         the owner's profile: ownerProfile(), ownerName(fallback), ownerTimezone()
    db.ts            node:sqlite + schema/migrations
    bus.ts           in-process event bus (thread events, app events)
    flow.ts          connecting something step by step (see "Connecting things")
    log.ts           tiny structured logger
    http/            Hono app: auth (local key, Cloudflare Access JWT), REST, SSE, static, the live view
    agents/          agent store (db rows + files under ~/.igor/agents/<slug>/), prompt builder
    threads/         threads, message store, event log, conversation actor (run queue, steering)
    brains/          claude.ts (Agent SDK, CLI in the computer), chatgpt.ts (TanStack AI + Codex in the computer),
                     and signing in to them
    tools/           tool registry, approvals, igor's own tools
    connectors/      connector catalog, connecting them, MCP client manager (stdio/http), status + health
    channels/matrix/ Matrix channel (one account per agent, E2EE) and adding accounts
    computer/        VM + container lifecycle, image pull/build/test, takeover, live-view proxy,
                     Computer page panels (terminal, files + history, health), chores
    backups/         a backup of igor's home a day, and going back to one (see "Backups")
    scheduler/       schedules (one-off + recurring), watches, todos
    transcription.ts Groq whisper
    voice/           calls: the voice pack, what hears and speaks, whose turn it is (see "Calls")
  web/               Vite + React 19 SPA (TanStack Router + Query, Tailwind v4)
computer/            Dockerfile + scripts for the agents' computer image
prompts/             base system prompt and house rules (markdown)
macos/               the Mac app
scripts/app/         builds and releases igor.app (see "The app's folder")
```

## Home folder: `~/.igor` (override `IGOR_HOME`)

```
igor.db                     SQLite: agents, threads, messages, events, runs, schedules, watches,
                            todos, approvals, connector settings, matrix seen ids, kv
settings.json               global settings (port, public URL, default models, owner name + timezone, …). One that can't be
                            read is never replaced by the defaults: igor says so and waits until it can
secrets/                    0600 files: local-key, chatgpt.json (its sign-in), claude-api-key, groq-key, …
shared/USER.md              about the owner: the profile's "about" (shared by all agents, user-editable)
shared/memory/*.md          shared memory notes
agents/<slug>/AGENTS.md     role + personality (user-editable, shown in UI)
agents/<slug>/memory/*.md   the agent's own notes
connectors/<id>/            who is connected, its sign-in, and igor's copy of the program it uses (0600/0700)
plugins/<id>/               a plugin from the index, as it was published; what it keeps is in connectors/
channels/matrix-<agentId>/  token + crypto store of a Matrix bot account
files/<id>-<name>           what was sent in chats, in and out; the `file` table has each one's own name and chat, and follows
                            it when the owner renames or trashes it
history.git/                every version of the files in agents/ and shared/
vm/                         Colima's and Lima's home with the computer's VM and its disk
docker/                     the docker CLI's config (the context of that VM)
backups/now/                where a backup is put together and looked at, on its way to the folder the owner picked
restore/                    a backup that takes its place at the next start
before-restore/<when>/      what was here before one did
cache/                      downloads that can be fetched again (npm packages of connectors, …)
voice/                      the voice pack: what calls hear and speak with. Only there while calls are on
runtime/<hash>/             igor.app's copy of computer/runtime, which the VM shares
logs/                       igor.log: everything igor says, and what Bun says when it crashes
server.json                 the running server's pid and addresses, or what keeps it from starting
server.lock                 held by the running server: one per home
boo.igor.server.plist       igor's launchd job, while it doesn't start at login
```

## Owner profile (`src/server/owner.ts`)

`OwnerProfile = { name, timezone, about, matrixUserId, showsWork }`, `null` until onboarding saved a name.

- Storage: `name`, `timezone`, `matrixUserId` and `showsWork` in `settings.json` under `owner` (defaults: empty); `about` is the
  content of `shared/USER.md`, the same file the agents read and may extend through their memory tools.
- `timezone` comes from the browser during onboarding; when never set, the server's own Intl zone.
- API: `GET /api/profile` → `OwnerProfile | null`; `PUT /api/profile` (`OwnerProfileInput`: name
  required, trimmed, 1-60 chars; about up to 16k chars, the prompt's cap for USER.md; timezone a valid IANA zone, else 400). A save
  emits the `profile.changed` app event (so does any write to `shared/USER.md`: the memory API or an
  agent's remember/forget). `about` is optional and left alone when missing; the web sends it only
  when the owner edited it, with the text it was when they began. Is the file another by now, the answer is a 409 with
  what it says (`ChangedMeanwhile`), so a save never overwrites what the agents added. Notes are saved the same way.
- Server helpers: `ownerName(fallback = 'the user')` for prompts, tool descriptions and results;
  `ownerTimezone()` for "now" in prompts, schedules, the brains' `TZ` and the computer. Tool
  providers run per session, so descriptions pick up a renamed owner on the next session.
- Prompt slots: `{{owner_name}}` (name or "the user") and `{{user_profile}}` ("Name: …" + USER.md;
  "No profile yet." while no name is saved, whatever USER.md holds).
  Default agent instructions (written to AGENTS.md) name no person.
- `showsWork` (off until they want it) is for the main chats of every app. Off, a chat reads like texting: `buildTimeline`
  (`src/client/timeline.ts`) leaves out tools, thinking, notes, helpers and what other assistants wrote. A task's page always has them.
- The Matrix owner (who a bot talks to) is `OwnerProfile.matrixUserId` (asked when the first account is added, and in
  Settings → Matrix); each channel row's `config.ownerUserId` follows it, never a default.
- Web: the first run asks for the name in a step of its own (`routes/first-run.tsx`) and saves the browser's timezone
  with it.

## Data model (see `src/server/db.ts` for the authoritative schema)

- **agent**: id, slug, name, avatar, description, brain (`claude`|`chatgpt`), model, effort,
  approvals (`smart`|`always`|`never`), connectors (enabled ids), createdAt. Instructions + memory are
  files.
- **thread**: id, agentId, kind (`main` | `task`), title, parentThreadId, brainSessionId (Claude session
  id / codex session id), status, createdAt, updatedAt. Every agent has exactly one `main` thread: the
  conversation shared by the web app and Matrix. `task` threads are background runs (reminders, watches, helpers).
  - A task knows what started it (`source`, and the schedule's or watch's `source_id`). What its last run came to
    (`lastRun`) is its newest `run` row, or that it waits: for its turn, or for a provider that's signed out. An agent's
    list has every helper and the newest run of each schedule and watch.
  - A main thread knows until when the owner has read it (`read_at`, one answer for every app). It only goes forward: an app
    says what was on screen, what the owner writes anywhere reads all before it, and so does their read receipt on Matrix.
    `unread` counts what the assistant said since then that can be seen.
- **message**: id, threadId, role (`user`|`assistant`|`system`), parts (JSON, see `shared/types.ts`),
  source (`web`|`matrix`|`schedule`|`watch`|`agent`|`system`|`takeover`), createdAt, runId. Stored when a message is
  complete (user message on arrival; assistant message at run end, folded from events). `createdAt` is later for each
  message of a thread than for the one before it, so pages, reading and order go by it alone.
  - `context` is what only the model reads, before the text: what started a task, which agent wrote, a helper's report, how a
    takeover ended. One without parts is nothing but that, and no app shows it.
  - `taskId` is the task whose run sent it into the chat (not stored: the run knows its thread).
  - What the owner or another assistant writes while a turn streams leaves an `interjection` part where it came, and goes
    into that turn (`steer`), one message at a time. One that is refused, or taken by a turn that then fails, waits for the
    next turn, in the order it was written. What the assistant sends there from elsewhere meanwhile (a call, a schedule) leaves one, too: on its
    own it would stand above all of that turn.
  - A `reply` part, always the first, is the message it answers: its id, whose it is and how it begins. A `reaction` part is an
    emoji of the other side's. A turn can say several things, each in a bubble of its own (on Matrix too): an assistant's text is stored as
    one part per paragraph, a list, code or what a line ending in ":" leads into staying whole (`shared/pieces.ts`). The
    apps show one only once it's whole, never word by word. `part` is the place of the one that's meant. Assistants name messages by the first 6 characters of their id, which is in the header of each one the
    owner wrote (`#k3J9xa`).
  - An assistant hears of the owner's reactions with its next turn in that chat (`threads/reactions.ts`, kept in kv until a turn has
    told it). A yes or no (`isAnswer` in `shared/emoji.ts`) on something the owner hasn't written after starts one at once.
  - `waits`: no turn has taken it yet. After a restart those go on, however old. A turn a restart cut off doesn't: what it had written is kept, its chat
    says so, and whoever started it hears it (the owner for a schedule or a watch, the parent for a helper).
  - What went wrong is a system message with `problem` (`threads/problem.ts`): one sentence, and a card for signing in when
    that's the way out. `retry` is the thread whose last turn can go again (`POST /api/threads/:id/retry`). What fails for
    something that passes (no network, a busy provider) goes again by itself for 15 minutes first.
  - What igor says by itself (a sign-in that ends, a plugin that was stopped, no backup) is a system message with a card.
- **event**: threadId, seq, runId, type, data (JSON). Append-only AG-UI event log of runs, used to
  stream live to the web and to resume a reconnecting client (`after=seq`). Pruned: events of runs
  older than 2 days are deleted (messages remain).
- **run**: id, threadId, trigger, status (`running`|`done`|`error`|`interrupted`), startedAt, endedAt,
  error.

A page of messages (`MessagesPage`) also has the approvals of that time that don't wait any more, and how its turns ended when
they failed or were stopped, so a chat reads the same on every device and after a reload.

A turn takes two hours at most. How many run at once is limited for background work only, so the owner never waits for it, and one
that waits for an OK doesn't count. A conversation that got too long for its brain goes on in a new session that starts with the
recent messages (`brains/history.ts`).

## Streaming (AG-UI)

All live activity is AG-UI events (types from `@tanstack/ai` — it pins `@ag-ui/core`; never install a
second copy). The conversation actor appends each event to the `event` table and publishes it on the
bus. Apps subscribe with SSE: `GET /api/threads/:id/stream?after=<seq>` (event id = seq). Three events have
names: `ready` (you have all there is; from here it's live), `ping` (every 20 s) and `reset`: the events after
`after` aren't there (they are kept for 2 days, or the log started over), so read the newest messages again and
go on from their `lastSeq`.

A message gets its id from the app that sends it (`PostMessageInput.id`), so sending it again after a lost
answer doesn't post it twice. An app keeps its last 10 chats as they are, and only the one on screen streams.

Besides brain events, igor emits `CUSTOM` events:

| name | value |
|---|---|
| `igor.user_message` | a stored user message (so Matrix/scheduled input appears live on the web); not one with nothing to show |
| `igor.message` | a stored assistant/system message (final, folded) |
| `igor.approval` | `Approval` (requested / resolved); a task's is in the agent's main thread, too |
| `igor.reaction` | `{ messageId, reactions }`: all that are on that message now |
| `igor.run` | `{ runId, status, at }` run lifecycle (running, done, error, interrupted), with `private` (a turn the owner didn't start) and `quiet` while it runs |
| `igor.activity` | short live progress line, e.g. "Browsing booking.com" |
| `igor.takeover` | `Takeover` (requested / active / done) |

### Finding what was said

`GET /api/search` looks through every main thread with the index `recall` uses (`message_fts`: text and context), then keeps
only messages where the owner can see the words (`threads/visible.ts`). It finds 30 at a time, newest first. `messages?around=<id>` is the page with a hit, `after` the ones
that follow. `things.ts` finds what has a name: todos, schedules, watches, errands, notes and files.

## Connecting things (`src/server/flow.ts`)

Plugins and Matrix accounts are connected by plain code that says what it is doing (`working`), waits for the owner
to do something elsewhere (`you`, `until`) or asks for something (`ask`). Each of these is a `FlowStep` (`shared/types.ts`), and
the web app shows any of them the same way (`src/screens/connect/flow.tsx`), so a plugin has no interface of its own.

- The server goes from step to step by itself and publishes `connectors.changed` or `agents.changed`. Clients start, answer, act and
  cancel (`shared/api.ts`). An answer names the number of the step it is for, and numbers never repeat, so one that comes late is
  refused.
- What is there stays until the new sign-in works, and only then is replaced. Cancelling aborts the flow's signal: its programs stop,
  and a half-made sign-in goes. So does an hour without an end.
- What was typed into a secret field is never in a step.
- A step's action is a link, opened where the owner is, or something igor does on its own machine (open Bridge).

Signing in to a brain isn't such a flow: it is always the provider's page (`BrainSignIn` in `brains/types.ts`, below).

## Brains (`src/server/brains`)

The owner knows them as providers. Interface in `brains/types.ts`. One `BrainSession` per thread, opened lazily, closed after 10 min
idle (resume via stored session id). Max 4 live sessions; the least recently used is closed first.
Both need the computer for a turn, so until it is up their state is `waiting`, not `signed_out`. Only for Claude is it also unknown
then whether somebody is signed in; the last known account is kept (`claude.plan` in kv).

Signing in gives two links (`SignInProgress`): `here` comes back to igor's machine by itself, and `elsewhere` ends in something
the owner pastes into igor. Which one a client gets depends on the address it has igor open at: localhost or the public one. Over SSH it is localhost, too, and the page doesn't get back: then its address is pasted, for both.
Whoever is signed in stays until the new sign-in worked.

- **Claude (default)**: `@anthropic-ai/claude-agent-sdk` `query()` in streaming-input mode on the Mac; the CLI process itself
  runs in the computer. `spawnClaudeCodeProcess` (`brains/claude-spawn.ts`) turns the SDK's spawn into `docker exec -i -u abc -w
  /config/workspace/<slug> … igor-computer igor-run claude-<thread>-<rand> claude <flags>`: the version igor chose (see
  "Claude Code and Codex updates" below), one process group per session, stopped with `igor-run --kill` (killing the docker client doesn't stop it),
  `igor-run --kill-all` once when igor starts, before anything can start there (every igor-run start awaits it). The env is
  translated, not passed through (no Mac HOME/PATH/USER; `HOME=/config`, `CLAUDE_CONFIG_DIR=/config/.claude`,
  `AGENT_BROWSER_SESSION`, `TZ`), without anything that would choose another account or server. Native tools `Bash Read Write
  Edit Glob Grep WebSearch WebFetch TodoWrite`, `permissionMode: 'dontAsk'` (the computer is the boundary; igor's approvals stay
  inside its tools), `additionalDirectories` = the agent's folder, `shared/`, `files/`, `/config`, `/tmp`. igor tools as an
  in-process SDK MCP server (`brains/claude-mcp.ts`, `mcpServers.igor`, 45-min per-call timeout) carried over the same stdio
  pipe: no port and no tool token reach the computer. Custom system prompt, SDK isolation (`settingSources: []`, auto memory
  off, `CLAUDE_CODE_DISABLE_CLAUDE_MDS=1`), no-fallback env flags. Events translated with `translateSdkStream` (strip
  `mcp__igor__`). Sessions resume from transcripts on the `/config` volume (stable cwd). If the computer can't start, the turn
  stops with one notice (never a fallback to the Mac).
  - **Its sign-in** is Claude Code's own, `claude auth login` in the computer (`claude-login.ts`,
    `computer/runtime/igor-claude-login`). Claude Code keeps and renews it in `/config/.claude`; igor never sees a token. The
    page for `here` comes back to a port on localhost where Claude Code listens, but in the computer, so igor listens on that
    port of the Mac and hands the code over (`claude-relay.ts`). The page for `elsewhere` shows a code to paste. Who is signed
    in comes from `claude auth status --json`.
  - **Or an API key** (`claude-account.ts`): tried first, kept in `secrets/claude-api-key`, and given to each process by name
    only (bare `-e NAME`, the value in the docker CLI's own env). One or the other: a new one ends the old.
  - A changed sign-in stops idle processes at once and busy ones before their next turn. A turn that fails for a sign-in that
    looks good counts as signed out only the second time in a row, because a renewal that just didn't work looks the same.
- **ChatGPT plan**: TanStack AI `chat()` with `codexText` from `@tanstack/ai-codex`. Codex runs in the
  computer: the "docker" sandbox provider (`brains/codex-sandbox.ts`) turns each command into
  `docker exec -i … igor-run <session> bash -c …` (one `codex exec` per turn, cwd
  `/config/workspace/<slug>`, stopped with `igor-run --kill`). `CODEX_HOME=/config/.codex` on the
  computer's volume has its threads and no login. Codex's shell, unified exec and
  apply_patch are on, `danger-full-access` + approval `never` (the computer is the boundary); apps,
  plugins, memories off. igor tools as TanStack server tools over a per-turn bridge bound to the Mac's
  127.0.0.1 only, reached from the container at `host.lima.internal` (Colima forwards it to the Mac's
  loopback); its bearer goes in by env var (`bearer_token_env_var`), never in an argv.
  - **Its sign-in** is igor's own (`chatgpt-auth.ts`), OpenAI's OAuth for open-source apps with PKCE. The first one registers
    igor for that account and brings its client id, which later ones reuse. Tokens are in `secrets/chatgpt.json` on the Mac, are
    renewed one at a time, and never enter the computer. The page comes back to a free port on 127.0.0.1; on another device that
    address doesn't load, and is what the owner pastes.
  - **The relay** (`chatgpt-relay.ts`): Codex gets a model provider of its own, at a port on the Mac's loopback, and a key that
    is good for one turn. The relay takes only that key and the three routes a turn needs, and puts the real token in. It also
    keeps what OpenAI said no with, which Codex drops, so igor can say what is wrong.
  - Who is signed in is known without the computer. Whether it still works shows in the account's list of models, which igor asks
    OpenAI for at most hourly while somebody looks and twice a day otherwise (a sign-in nobody uses ends after 30 days).
  - A Codex thread belongs to the account it was made with. With another one, the conversation goes on in a new thread that
    starts with the recent messages.
- **Claude Code and Codex updates** (`brains/harness.ts`, `harness-plan.ts`, `harness-registry.ts`,
  `computer/runtime/igor-harness`): independent of igor's releases and of the image. Each version is npm-installed into a folder
  of its own on the `/config` volume (`/config/.igor/harness/<cli>/<version>`, uniform `bin/<cli>`), checked (`--version`, and
  `codex features list`) before it counts, and switched to with an atomic `current` link; `previous` remembers the one before.
  Without one, or when the image brings a newer one, the image's `/usr/local/bin/<cli>` runs: the baseline and the fallback; an
  installed Claude Code that a newer igor's SDK is known not to work with (its manifest) goes back to the image's at once.
  npm installs from registry.npmjs.org whatever `~/.npmrc` says, and the computer isn't recreated meanwhile. igor-run, the sign-in, `claude auth` and
  Codex's command all go through `igor-harness bin|exec`. Running processes keep their binary; after a switch idle Claude
  processes stop and the next turn starts the new one (and its model list). Versions nothing uses are pruned.
  igor asks npm for the latest of each hourly (and on "Check for updates"), from the Mac. A Claude Code version is offered only
  if its release manifest (`downloads.claude.ai/claude-code-releases/<v>/manifest.json`, `sdkCompat.testedWrapperVersions`)
  lists igor's Agent SDK, and never below the SDK's own `claudeCodeVersion`; Codex: npm's latest, not deprecated. Never a
  downgrade, never newer than npm's latest (an unpublished version counts as withdrawn). "Previous version" only goes back. `settings.updates.agents` (`manual` default, `daily`, `weekly`; the update button's "Update automatically" sets `daily`): by itself igor installs only a version out for a day,
  at most once per period, while nothing is busy (checked again right before switching), and leaves a version that failed twice or
  that the owner went back from; "Update" installs the newest at once. Claude Code never updates itself (`DISABLE_UPDATES=1`),
  nor Codex (`check_for_update_on_startup=false`).

## Tools (`src/server/tools`)

One registry of `ToolDef`s (see `tools/types.ts`): igor's own tools + every enabled connector's MCP
tools, namespaced `<connector>_<tool>` (e.g. `mail_query`). Each tool has an **effect**:
`read` | `write` (reversible, internal) | `external` (speaks for the owner / leaves the house) | `money` |
`destructive`. Approval policy (per agent). `never` asks nothing. `always` asks for everything that changes something
outside igor, also what a card was told never to ask about. `smart`, the default:

- `read`, `write`: never ask.
- `external`: ask only when the run was not started by a fresh message from the owner (scheduled/watch/
  helper runs, an assistant's hello), unless the tool call is a `send_to_user`.
- `money`, `destructive`: always ask (one card covering everything in the call).

Approvals block inside the tool call, emit `igor.approval`, appear inline in the web chat, also a background task's (and as a
Matrix message when a bot is connected: reply ✅/❌ or yes/no), and resolve on the first answer
(after 30 min without one it isn't done, which is no "no": a background task is then
unfinished, says so in the chat and can be tried again). "Never ask before …" on a card (`always`, where it `canAlways`) sets that connector tool's policy to `allow` and then says yes; it
isn't there for `money`, `destructive` or igor's own tools. It goes when the plugin is disconnected, and doesn't count once that tool
has become `money` or `destructive`, by an update of igor, the plugin or its server.
A denied call returns a result starting `Not approved:` (matched by `DENIED_RE` in
`src/shared/tool-result.ts`, so the UI shows it as denied whatever the owner is called).

Brains reach the registry over their own channel, with the run's `ToolContext` (agent, thread, run,
trigger): Claude through an in-process SDK MCP server on its stdio pipe, ChatGPT as TanStack server
tools over the per-turn loopback bridge.

igor's own tools: `send_to_user` (text and/or files: igor file ids or paths on the computer; `reply_to` a message), `say_in_call`, `call_user`, `react`,
`remember`, `forget`, `recall` (FTS over memory + past messages), `schedule` / `list_schedules` /
`cancel_schedule`, `watch` / `list_watches` / `cancel_watch`, `todo_add` / `todo_list` / `todo_done`,
`delegate` (background helper task thread; result comes back to the main thread; with a helper id, more for one of its own helpers, or `stop`), `ask_agent` (hand a
message to another agent), `update_profile` (the agent's own name, line and picture), `set_owner_profile`, `show_action` (a card
with one button, like connecting a plugin; in the main chat a message of its own), `computer_request_human` and `computer_ask_ok` (below).

## Plugins (`src/server/connectors`, `src/server/plugins`)

The owner reads "plugin" everywhere; the code says connector for anything assistants get tools from. There are three kinds: the
built-in ones (`plugins/builtin.ts`), which need the whole Mac and run inside igor; the ones from the index, whose code runs in a macOS
sandbox (`plugins/sandbox.ts`) that reaches only the hosts they name (`plugins/way-out.ts`); and the owner's own. What each can do is
in the `igor.json` of its folder in `plugins/`. The index and the packs come from the branch `plugins` of igor's repository, and an
older copy with the app (`plugins/catalogue.ts`). `plugins/follow.ts` keeps what is installed at the version the index names.
[plugins.md](plugins.md) is for who writes one, [releasing.md](releasing.md#plugins) for who lets them in.

Catalog of connector definitions (id, name, icon, description, how to connect it, how to launch its MCP server or its own tools,
health check, per-tool effects). A built-in is on when somebody is connected (`linked` in its `config.json`), and the owner's
own ones have a switch. Each enabled connector's MCP server runs once, shared by all agents, started lazily, restarted with
backoff, stopped after 15 min idle.

| | Through | Its sign-in |
|---|---|---|
| `email` | IMAP and SMTP in-process, for any mailbox | the address and, for most, an app password |
| `mail` | Proton Mail Bridge on the Mac, IMAP and SMTP in-process | Bridge's username and password for mail apps |
| `calendar` | [proton-cal](https://github.com/cheeseandcereal/proton-cal) (unofficial), its MCP server | `proton-cal login`, answered by the flow; the password isn't kept |
| `drive` | Proton's [Drive CLI](https://proton.me/download/drive/cli/index.html), one process per call, one at a time | its own link to Proton's page |
| `pass` | Proton's [Pass CLI](https://protonpass.github.io/pass-cli/) behind [a community MCP server](https://github.com/hesreallyhim/proton-pass-community-mcp) with igor's write policy | its own link to Proton's page |
| `beeper` | Beeper Desktop's MCP server, over HTTP, and its API for marking chats read | an OAuth token, after a yes in Beeper (`approve.ts`) |
| `bank` | Enable Banking, read-only. Not built in: its code (`plugins/bank`) runs in the sandbox | the key file of the owner's own application there, then the bank's page, whose last address is pasted |
| `findhub` | GoogleFindMyTools (unofficial), a Python helper | Google's page in a Chrome window on the Mac |

- **Programs** (`programs.ts`, `own.ts`): igor downloads its own copy into `connectors/<id>/runtime` when it is needed, and uses
  no other. It counts only with the right checksum, and Proton's also with Proton's signature. Versions are pinned in igor,
  except the Drive CLI's: Proton ends old ones, so igor follows their newest.
- **Sign-ins** are igor's own, in the connector's folder, apart from those of the same programs in the owner's Terminal and
  Keychain. A new one is made beside the old one.
- **Bridge** picks its ports and signs its own certificate, so `bridge.ts` finds its process by Proton's signature, sees which
  ports it listens on, and takes the certificate from there. Bridge shows the owner every wrong login, so igor tries a refused
  one only once more.
- **Health** says what is wrong and, if something helps, what (`Health.fix`): connect again, or open the app on the Mac.
- **Sign-ins that run out** (`Linked.ends`): a week before, the plugin's page offers to renew it, and an assistant who uses it says so
  once in their chat. That needs no model.
- **Very many tools** don't fill a conversation. ChatGPT's Codex always looks tools up when it needs them. For Claude, the smallest
  plugins are in view until `ROOM` (`brains/claude-mcp.ts`) is full, and of the others it sees only the names until it looks them up.
- `bank` ran inside igor once: at a start, `plugins/moved.ts` gives a sign-in from then to the plugin.

The owner's own (`custom.ts`) are an npm package (run with `npx -y`), a command, or a URL. Programs are
looked for, and get a PATH, in `proc.ts`: the person's own places first, then `connectors/node-bin`, where
`node`, `npx` and `bunx` are the Bun that igor runs on. So a package from npm works on a Mac without Node,
also one that starts with `#!/usr/bin/env node`. What is downloaded is in `~/.igor/cache`. A first start may take minutes (the download), and a start that fails is explained
from what the program said.

They run on the Mac, not in the computer: some need its apps (Bridge, Beeper Desktop), and none of their sign-ins should be where
assistants can read them.

Event sources (new mail, new chat message) feed **watches** without calling the model unless a watch
matches. When a source can't be looked at for an hour, its page says so and one chat hears it once. A watch ends only after a look
later than its deadline, so what came while the Mac slept still counts; if igor can't look, its task is told that, not that nothing arrived.
One thing can have two ids (Beeper's tools give a chat's short one, its messages the long one): an event has to carry every id a tool gives, or
the watch is set, looks fine and never fires (`withLocalIds`).
A recurring schedule skips a time while its last run still goes.

## Computer (`src/server/computer`, `computer/`)

One long-lived Docker container `igor-computer` on Colima profile `igor`, from
`computer/Dockerfile` (FROM `lscr.io/linuxserver/webtop:debian-xfce`, + Google Chrome/Chromium with a
persistent profile and remote debugging on 9222, + `agent-browser`, + xdotool/scrot). Volume
`igor-computer-config` mounted at `/config` keeps everything (home, browser profile, installed tools).
Desktop streamed by Selkies on container port 3000, `SUBFOLDER=/computer/`, proxied by igor (HTTP +
WebSocket) on an origin of its own (`http/view.ts`): `http://localhost:7430/computer/` on the Mac
(`computer.viewPort`, with the local key) and `<computer.viewOrigin>/computer/` behind Access.
Whoever watches, the screen stays 1440x900 at 96 DPI. Selkies' own drawer is off; igor adds a keyboard and a
paste button to its page on touch screens (`computer/view-extras.ts`), and zoom: two fingers are igor's, one finger is
Selkies' (`computer/view-zoom.ts`). That scales Selkies' container with a CSS transform, which works because its client
reads where the picture is on the page for every touch.

A start that failed is `ComputerStatus.failed` with the reason in `detail`, until the owner or a later try gets further. The reasons are
igor's own words; what Docker, Colima or a test said is in the log.

The agent works in the computer natively (its harness runs there: shell, files, the `browser` wrapper
around agent-browser, screenshots with `import -window root` + reading the image). igor adds two tools: `computer_ask_ok` puts the usual approval
card in the chat for one thing in the browser, and waits for the answer (with **Asks first** on never, it says to go on); `computer_request_human` (non-blocking: creates a takeover, sends a `take_over` card in the conversation, returns at
once; when the owner presses Done, a message for the agent alone is added to the thread and it gets a new turn).
While a takeover is open igor keeps `/run/igor/takeover` in the container and `browser` refuses.
`send_to_user`'s `files` take paths on the computer: igor's files/agents/shared folders (same path on both sides)
directly, other paths under `/config` or `/tmp` copied out with `docker cp`.

Upkeep runs in the host's health tick (60 s): DevTools checks and a graceful Chrome restart, the
nightly Chrome restart when idle, image updates once nothing is busy (no turn, live harness, open
takeover or sign-in), and tab clean-up: after each command `browser` leaves its session's tab list in
`/run/igor/tabs/<session>.json`, the tick reads them in one exec and closes agent tabs unused for 2 h
(tabs the owner opens are never tracked).

**The VM** (`computer/vm.ts`). On a fresh install igor creates the Colima profile itself
(`--vm-type vz --mount-type virtiofs`, `--activate=false` so the owner's default docker context is
left alone): half the Mac's memory (2–16 GiB), half its CPUs (1–8), a 100 GiB disk, sharing only
igor's `agents/`, `shared/`, `files/` and `history.git` folders and `computer/runtime`. Everything of
Colima, Lima and docker is in igor's home (`COLIMA_HOME`, `DOCKER_CONFIG`; `toolEnv()` in `docker.ts`), so
it can't clash with the person's own and goes when that folder goes. macOS limits the length of a
socket's path, so a very long `IGOR_HOME` is refused with a message. Override in `settings.json`
under `computer.vm`. An existing VM that differs is never restarted on its own: Computer, Health says
so, with a button that restarts it (`POST /api/computer/apply-vm-config`).

**The image** (`computer/image.ts`, `image-hash.ts`). The computer runs `igor-computer:<sha12>`, a
content hash of `computer/`. igor pulls it prebuilt from `ghcr.io/daniguardiola/igor-computer`
(amd64 + arm64, published by `.github/workflows/computer-image.yml` after each change; right after a
push igor waits up to 3 hours for it), runs `computer/test.sh` against it in a scratch container, and
only then switches the computer over, when it is idle. Pulls go through the Docker Engine API
(`computer/pull.ts`), whose byte counts give the first run its progress bar. The previous image is kept for a one-click
rollback. If it can't be pulled, igor builds it on the Mac (about an hour, ~7 GB). A fork that changes
`computer/` publishes its own images with the same workflow: make the package public once (a package
pushed from a private repository starts private) and set `computer.imageRepo` in `settings.json`,
e.g. `"computer": { "imageRepo": "ghcr.io/<you>/igor-computer" }`.

**The Computer page** has four tabs: **Screen** (the live view), **Terminal**
(xterm.js over a same-origin WebSocket into one shared tmux session, `owner`, that the agents can
read), **Files** (one tree over igor's `agents/`, `shared/`, `files/` and the computer's
`/config/workspace` and home folder, `/config`, with a git-backed history of every edit in `<igor home>/history.git`, made with the Mac's git or, where
there is none, the computer's, in a throwaway container that sees only those folders) and
**Health** (what `igor-status` reports every 60 s, updates, rollback, and what is running). Chores
run from the health tick while nothing is busy: recycling a bloated Chrome and a weekly
tidy.

## Backups (`src/server/backups`)

One a day of igor's home, to a folder outside it (`settings.backups.folder`: a synced folder, another disk). There are none
until the owner picks one.

- **What a backup is:** a `.tar.gz` of the home, encrypted with [age](https://age-encryption.org) for a passphrase, the recovery
  key. Nothing in it needs igor: `age -d <file> | tar -xz` opens it. The database is copied first with SQLite's own backup, the
  files after it. igor has to have the key to make one, so it is in `secrets/backup-key`; it is shown once, when it's made, and
  turning backups off forgets it.
- **What isn't in it** (`STAYS` in `archive.ts`, which a restore leaves alone, too): this machine's own (its keys, who runs), the
  computer's VM, what can be fetched again (`cache/`, `runtime/`, the connectors' programs), logs, and `channels/`: a Matrix
  session that goes back a day loses messages, so on another Mac each account is signed in to again. Of the computer there are
  the assistants' working folders (`/config/workspace`), when it runs.
- **One counts when it opens.** It is written as `….partial`, decrypted and unpacked, its database checked
  (`PRAGMA quick_check`), and only then gets its name. When a file isn't in it, because igor can't read it, Settings names that file.
  Kept are all of the last week, the last of each of 7 days and of 4 weeks, and always the last one that had everything. A part of the name says which key opens it, so igors that share a folder leave each other's alone.
- **When it doesn't work** it's tried again every hour, Settings says why, and after three days a chat does, once. A folder that is
  gone is never made again: it could be an unplugged disk's, and would fill this one.
- **Restoring** (`restore.ts`) opens the backup beside what is there, changes the whole paths in it to this home's and keeps this
  machine's port and computer (its image, the size of its VM). igor then starts again, and before it opens anything, with the home
  to itself, moves what is there to `before-restore/<when>` and the backup in. Cut short, the next start goes on. `workspace.tar.gz`
  is unpacked into the computer when that is up; files that are there already stay.

## Calls (`src/server/voice`)

A live conversation with an assistant, out loud. It has a thread of its own (`kind: 'call'`, its parent is the main chat): what the owner
says is a user message there (its part has `spoken: true`), the answer is the assistant's message, and the call reads it aloud while it's
written. The chat gets one entry for it when it's over, with a `call` part: how long it was and a list of what happened. The protocol is
`src/shared/voice.ts`.

**A call and its chat** are two conversations of one assistant, each with its own session (`threads/calls.ts`, `threads/conversation.ts`):

- **On the phone it only looks.** Its session has the tools that read, `send_to_user`, `hand_over` and `hang_up` (`inCalls`), and none of the
  computer's (Codex runs read-only: without a shell it could still patch files); its effort is low, whatever the agent's is. So nothing can
  be done twice, and the answer comes soon. The prompt is that of the chat, with `prompts/call-thread.md` for the rules and, in `<chat>`,
  the end of the chat, the lists of earlier calls, what a turn that still goes on in the chat has written so far, and the
  watches (`chatBefore`).
- **The call is the bridge, and nobody reads its transcript.** While it goes on the chat knows of it only what `hand_over` briefs say. When it's
  over, a last turn of the call (`sumUp`) sees to what is still open and writes the list of what happened, a line for each thing: `did` in the
  entry's `call` part, with `noted`. That is what the owner sees in the chat, and what the chat's next turn and the next calls are told
  (`threads/call-record.ts`), with the work that was stopped or broke off. The main chat waits for a list that is being written; a call that
  begins gets the end of what was said instead, as it does when no list could be written. `recall` finds the words.
- **What they didn't hear** the call's assistant is told, and it decides whether that still matters. In the transcript the text has `heard`: up to
  where they heard it (counted in sound that was played, so about a word off).
- **`hand_over`** writes to the main chat, as a message only the assistant reads (source `call`). It counts as asked for by the owner, so
  approvals are what they are for a written message, and their cards are in the chat. Not so when a turn that igor began after they hung
  up hands something over: that has a turn of its own, and asks before it sends anything. The turn gets `prompts/handed-over.md`. What
  they should hear it says with `say_in_call`: a message in the call, spoken as soon as nobody is speaking. Once the call is over, that
  puts it in the chat instead.
- **Spanish** has a model of its own and a file for each voice, so it's the chosen voice, too. An install that lacks some gets them by itself
  (`addVoices` in `voice/voice.ts`); until then one like it speaks.
- **The call's language** (multilingual calls) is the one they spoke last; nothing the chat says changes it. Work from the call is told it.
  `say_in_call`, and a `send_to_user` that would be read out, in the other language goes back once to be written in the call's. What still
  isn't in it is not read out: they hear that it's in the chat. What still waited to be said when they changed
  the language (an opening they spoke over, say) the call's assistant is given to say in the new one.
- What goes on after the owner helped with it on the computer is still the call's.
- **What was said before `hand_over` is not said again.** Claude Code asks for more words when the last step of a turn has none, also when
  it spoke before that, and the answer was the same thing again, shorter. `CLAUDE_CODE_TERMINAL_MCP_TOOLS` (`brains/claude.ts`) keeps it from
  asking after `hand_over` and `hang_up`, nor after what tells them something in the chat; `claude-silence.test.ts` tries that with the real Claude Code. As nobody asks then, `hand_over` itself tells a
  turn that hasn't said its piece to say it.
- **Only the assistant stops what was handed over** (`hand_over` with `stop`), when the owner asks for that. The word "stop" and the Stop
  button end the talking: the word can also be about the call, and no rule can tell. With work going on, the word goes to the assistant like
  any other, with a note that nothing was stopped by it.
- **Stopping it** ends the chat's turn at once when something from the call is done in it, because a brain may read a note only after its work.
  What else that turn was given, such as a message the owner had typed, begins again in a turn of its own. What was stopped has
  `waits = -1`, so nothing takes it up again.
- **Each is told of the other**, at the start of its next turn: the chat the lists of calls that are over, the call what was written in the chat,
  what it was told there, and what is still being done. `call.told.<thread>` says up to where; a turn that failed gives it back. The call writes its list in one short turn.
- **At hang-up** the list includes relevant details regardless of what was heard. If an answer or result was cut off,
  the main assistant gets the missed text privately and decides whether to send a follow-up. What the owner said last
  is still answered: that turn knows nobody hears it any more, and hands over or writes in the chat. When igor is killed during a call, the
  next start writes the entry and has the list written, and says so when a turn was cut off.
- **Results wait for the moment**: what came of some work, or that it went wrong, is said when neither of them speaks and no answer is being
  written, one thing at a time, and the assistant is told that it will be. An OK they gave meanwhile isn't asked for. What is with a helper
  by then, or waits for the owner's hands, isn't called done.
- **`hang_up`** ends the call for them. `call.ts` waits until the goodbye was heard; a "bye" said back doesn't change that, anything else
  they say does, also when they said it before the call of `hang_up` but the assistant couldn't know of it yet. It is told then that the call goes on.
  Whether it knew is a guess in places, and guessing wrong mustn't cost them a sentence: when in doubt the call stays open, and ends after 10 s in
  which nobody says anything.
- **The phone doesn't ring for its own call**: news of that chat waits until the call is over, and only what wasn't seen by then is news.
- A call in which nothing was said leaves nothing. The owner's search leaves out what was said in calls; `recall` finds it.

- **The assistant calls** (`call_user`, `voice/ring.ts`): in its chat it says what it's about, its first sentence and a note for itself; the tool waits
  until it's clear how that went. `voice.ringing()` is the call that rings now, one at a time and never during another. The phones are pushed
  `{ ring }`, and one that rings says so (`POST /api/voice/ring/:id`, `rings`). Until one does, or for 12 s, it's `isLoud: false`, and computers only show it. A phone that has no
  connection, no permission or no push never says it, so then it's `isLoud`, and they ring. That it's declined or answered is another matter: that ends it
  everywhere. `answer` comes before the call itself, because a phone may have to be unlocked first: nothing rings meanwhile. Who picks up says
  which one it was in `start` (`ring`), up to ten minutes late; igor refuses one it doesn't know, or any link could turn a microphone on.
  The opening is said without a turn, and `chatBefore` has the reason. The tool says what it
  does and how it went, and nothing about when to call: that is the assistant's and the owner's.
- **How it shows**: the web app follows `ring.changed` (`shell/ring.tsx`: a card, or the whole window with the ringtone, in one tab). The Mac app has no events, so it
  asks `GET /api/voice/ring?seen=`, which waits up to 25 s for something else than what was seen: a silent notification, and when it's loud the window in front. The phone is
  `Ringing.kt` and `RingActivity.kt`. The ringtones (`src/shared/ring.ts`) are made by `scripts/ringtones.ts`; the phone's build takes them from `public/`.

- **The voice pack** (`pack.ts`) is what makes calls optional: the models and the programs that run them, about 0.75 GB, in `voice/`.
  Nothing of it is in igor. Each file is pinned to a version by its checksum. That the folder exists says calls are on, so a download that
  was cut short goes on at the next start; `pack.json` says it's complete. Backups leave it out.
- **The engine** (`engine.ts`) is two programs, started for a call and ended a minute after the last one. `ear.mjs` hears: Silero says
  32 ms at a time whether somebody speaks, Parakeet Unified turns a stretch of it into words. It's a process of its own, in igor's Bun,
  because a native library that crashes mustn't take igor along. Pocket TTS speaks, on a port of 127.0.0.1. Both are in a sandbox without a
  way out to the network, to the owner's files (but the pack) or to write. Nothing else knows which models these are, so other ones, or a service, only have to be an `Engine`.
- **Whose turn it is** (`call.ts`) has no audio and no models in it, so its tests run on a clock of their own. `Listener` (`hearing.ts`)
  makes beginnings and pauses of the speech detector's numbers; after a pause of 0.55 s the words decide how much longer to wait:
  little after a full stop, long after "remind me to".
- **Talking over it** lowers the voice at once. It goes on after a nod, a cough or its own echo (`isNod`, `isSound`, `isEcho`), and stops at
  anything else. The next message then has a `context` with what the owner had heard of the answer, because the assistant wrote more than
  that. A turn that has used no tool yet is ended (`cutIn`); one that works goes on, and gets the message as a steer. "Stop" (`isStop`)
  and the Stop button end a look of its own, but not what was handed over; what is just being handed over gets through first.
- **No silence without a reason.** `prompts/call-thread.md` asks for short answers and a line before the
  first tool. When there is none, igor says what is being done, "One moment." after 4 s without a word, and "Still working on it." now and then.
- **What is spoken** (`speech.ts`) is the message without what only works on a screen: Markdown, links, code. Sentences are made as the
  text arrives, so the first one plays while the rest is written.
- **Ahead of the first word**: a call opens its session and that of the chat, and starts their brains' processes (`BrainSession.warm`).
- **The line** is a WebSocket (`/api/voice/call`), let in like a request: a key or Access, igor's own origin, not a removed phone. One
  call at a time, the latest wins. A call outlives its line (`voice.ts`, `Talk`): when that breaks, the call waits 20 s for the device that
  has it to dial again. What was being said goes on a second or two before where it was, in audio that was kept (`Call.goOn`): `start` has
  `played`, how far the device was, because a line can be dead for seconds while what is still there plays on. A device that dials by itself never begins a call nor takes one from another. igor
  says `alive` every 5 s, because a dead line can look like a quiet one. Up goes 16 kHz audio and how far the device
  has played; down 24 kHz audio, one clip a sentence.
- **Devices** (`src/client/call.ts`, the state for both) differ only in their `CallLine`: the browser and the Mac app with Web Audio
  (`src/web/lib/call-line.ts`, `public/call-audio.js`), the phone in Kotlin (`mobile/modules/phone`), so that a call goes on with the screen
  off. The phone has a choice the others don't (`CallAudio`): its speaker, or for the ear, with Android's proximity lock. The line says
  which one it is (`onSound`), and nothing when there's a headset. Taking the assistant's voice out of the microphone is the system's job,
  on each of them.

English is in the pack, in the word lists of `hearing.ts`, in `speech.ts`, in the lines of `call.ts` and in `prompts/call-thread.md`: another
language is another one of each.

## Channels

- **Web**: the SPA. Sends `POST /api/threads/:id/messages` (text + attachments), streams SSE.
- **Matrix** (`channels/matrix`): `matrix-js-sdk@42.4.0` with Rust crypto, its crypto store kept on disk through a patched
  `fake-indexeddb@6.2.5`, so E2EE sessions survive restarts. One account per agent, an encrypted DM with the owner (the channel
  row's `config.ownerUserId`, from `OwnerProfile.matrixUserId`). Accounts are added step by step (`setup.ts`, a flow as above):
  the account is made or signed in to on its server's page, which sends the browser back to `/api/matrix/setup/back/<key>` (no
  igor key needed, works once), or with its password where the server takes one. Then igor sets up cross-signing
  (`cross-signing.ts`), with the recovery key of an account that has keys already, or with new ones. Only the session is kept,
  no password; the owner's own account is refused. The owner picks an account per agent in its settings. Inbound
  text/images/files/voice (voice → Groq transcription) become user messages in the agent's main thread. Outbound: what
  the assistant sends (in a turn of the owner's once its DM exists, otherwise it opens one), its cards, approvals and takeover
  links. A DM that opens after the agent has spoken gets a short hello of its own (`helloOnMatrix`), not what it said before. Typing while running, 👀 after 20 s. A
  bot no agent uses (its agent was deleted) gets a neutral name, no avatar and no rooms (`channels/matrix/retire.ts`).
  - Replies and reactions go both ways, and the owner can take a reaction back. The table `channel_event` (`channels/events.ts`, for any
    channel) says which events carry which message. An answer to something that isn't in the room, because the owner wrote it in the
    app, has its words in front. The owner's reactions in the app stay there: the bot can't react for them.

## Security

- A backup has every sign-in of igor's in it, so there is no unencrypted one.
- Server listens on `127.0.0.1:7420` only. Every request needs the local key
  (`~/.igor/secrets/local-key`, as the `x-igor-key` header or the `igor_key` cookie) or
  a valid Cloudflare Access JWT (`settings.access`: team domain and aud) with an email in it: a service token has none, and is nobody.
  The key is never in an address, a command line or a log: a browser gets its cookie from a sign-in link
  (`POST /api/service/sign-in-link`, with the key), which works once, within a minute, on this machine.
  Being on localhost proves nothing: the computer reaches 127.0.0.1 too, and so does `cloudflared`.
- The live view is served only on origins of its own (`127.0.0.1:7430` with the local key,
  `computer.viewOrigin` behind Access), never on igor's, because the agents control what the container
  serves. Cookies don't separate ports, so igor also refuses requests that another origin's page makes
  (`Sec-Fetch-Site`, `Origin`), also for a frame, and its page can't be framed (`frame-ancestors 'none'`) and runs only its own scripts
  (`script-src`). Its cookies are stripped before anything reaches the container, and the container can neither set nor clear them. The frame it is in is sandboxed (`components/computer/view.ts`):
  what the container serves can't open windows or take the page somewhere else.
- The container's own server for its screen (`computer.streamPort`, 7431) gives whoever gets in a keyboard and the files
  shared with it, and any account or web page on the Mac can reach the port. So it wants a password that only igor has
  (`secrets/screen-password`) and an origin no page has; the proxy adds both. igor shows nothing as the screen before
  it has proved to be this computer's (`whoAnswers`), and takes another port when somebody else is there.
- A proxy in the environment (`http_proxy`) never sees requests to this machine: Bun would send them there, with the key.
- A plugin's keys are taken out of what its program prints and of every error, before the log, the owner or an assistant gets it
  (`redact`): what its manifest or a question of it doesn't ask for as plain text, and what it has igor keep. In the owner's own plugins
  it's every variable and header, but not where something is (a path, the computer an address leads to). One under 8 characters stays.
- What others wrote (the news a watch waited for, a helper's report) is given to an assistant between a start and an end with a random id in
  them (`threads/quoted.ts`), as information, and the task stands after it. `prompts/base.md` says only the owner gives a go-ahead.
- Approvals hold for tools. In the computer's browser and shell nothing stops an assistant: not to pay or send there without a yes is an
  instruction (`prompts/base.md`), and `computer_ask_ok` is how it asks.
- A call's audio is understood and made on the Mac: no speech service gets it, it's never written to disk, and what the voice is given to
  say isn't logged. From a phone or the web address it goes through the owner's Cloudflare tunnel, like everything else there. igor doesn't
  know whose voice it hears: what needs an OK is still a button, and `prompts/handed-over.md` has an assistant use `computer_ask_ok` before it
  pays or sends in the browser, whatever was said.
- The bridge that serves igor's tools to Codex listens on 127.0.0.1 only, with a random token per turn.
- The computer writes in `agents/`, `shared/` and `files/`, so a file there may be a link it made. igor follows one only within these
  folders (`shared-folders.ts`): the rest of its home can't get into a prompt, a note or a message that way.
- The Mac's git keeps the history of those folders, and never goes into a repository inside one, whose settings could name programs to
  run. Such a folder has no history.
- Connectors' sign-ins and ChatGPT's never enter the computer. Claude's is kept there, because its CLI is, and an API key for
  Claude is in the environment of its processes: assistants can read both.

## Remote access (optional)

igor is local-only out of the box. To use it from your phone or another computer, expose it with a
Cloudflare Tunnel and put Cloudflare Access in front of it:

1. Create a tunnel with `cloudflared` that sends a hostname you own, e.g. `igor.example.com`, to
   `http://127.0.0.1:7420`. Add a second hostname for the computer's live view, e.g.
   `igor-computer.example.com`, pointing at the same port. (Keep both one level under your domain:
   Cloudflare's free certificate doesn't cover `computer.igor.example.com`.)
2. Create one Access application covering both hostnames, with a policy that only lets you in and **HttpOnly** switched on (it is
   off in a new one). Both share its audience (AUD) tag, so the sign-in of the screen's host opens igor, too, and the page there is
   the assistants': without HttpOnly a script in it can read that cookie. The page tells igor when it can (`computer/view-extras.ts`),
   and Settings says so.
   Or make two applications, one for each. igor then takes each one's sign-in only on its own host (`access.viewAud`), but the screen
   wants a sign-in of its own, which browsers that block third-party cookies don't allow in igor's page before you opened the
   screen's address once by itself.
3. In Settings → Web access (`src/server/web-access.ts`), enter the address, and the one for the live view under
   **More**. Access's answer to a stranger names the team and the application, so the audience tag is only asked for when it
   doesn't (`POST /api/web-access/look`). They are `publicUrl`, `access.teamDomain` (with the scheme: it is the JWT
   issuer), `access.aud`, `access.viewAud` (empty with one application) and `computer.viewOrigin` in `settings.json`, and count at once.
   All or none: without Access igor answers nobody from outside, so half of them is refused. The page asks the
   addresses like a stranger would: Access has to answer with its sign-in for that very application. Whether the
   tunnel reaches igor is known when somebody came through it ("Last opened").

igor doesn't run the tunnel itself; run `cloudflared` however you like (for example as its own
launchd agent). Without a view host, the computer's screen can be shown on the Mac but not from
outside. The step-by-step version is in [phone.md](phone.md#a-web-address).

## Clients and the service

The service (the server process) has all the state and all the rules. The web app, the Mac app and the `igor`
command are clients: they use the HTTP API with an address and a credential (`Connection` in `shared/client.ts`
and `macos/Logic.swift`), and nothing in the API or the web app assumes they are on the same machine. What they say
about the machine ("this Mac", its name) comes from `GET /api/service`. One small part per client finds the igor of
its own machine without being told: `src/service/local.ts` and `Connection.onThisMac`, which read `server.json` and
the key.

The Mac app can show an igor that runs somewhere else instead ([below](#which-igor)). Its credential is then what a browser
there would have: the cookies of its sign-in.

A phone's app has the cookies of its sign-in, too. Besides, it sends `x-igor-phone`, the id it got from `POST /api/phones`
(`src/server/http/routes/phones.ts`). That opens nothing: who signs in is the owner, whatever they hold. It says which phone asks, for the
list in Settings, for its notifications, and to be taken off: with an id that isn't on the list, a request gets a 401 with
`code: "removed"` although its sign-in is good, and the app forgets igor. `ServiceStatus.api` goes up only when an older app would break.

### Notifications on a phone

`src/server/push.ts` sends them, with nothing of igor's in between: ordinary Web Push, encrypted for that phone and signed with
this igor's own key (`secrets/push.json`, its public half in `GET /api/service`), to the address that the phone's Play services
gave out. Google learns when, and how big.

- What is told is what waits for the owner (`waiting` in `http/news.ts`, as for the Mac app, and the answers to their own turns too),
  once it has waited five seconds: what is read or answered right away never rings. The server compares what waits with what the
  phones were told (`push.told`), at each change and after a start; what is gone was read or answered somewhere, and the phones hear that, too.
- An approval has no "read", so it waits half a minute while somebody has that chat open.
- The app's Kotlin (`mobile/modules/phone`) draws them and answers from them, without the app: the push wakes it, `PushReceiver`
  shows one conversation per assistant, and `AnswerReceiver` posts a reply, a Mark as read or an OK with the cookies of the sign-in.
  Only JSON from igor counts as sent: a sign-in page is a 200 as well. A reply that didn't get out stays in the notification as *Not sent*
  and goes when the app is opened, under the id it had from the start, so it arrives once. A Yes or Don’t is never sent later.
- Neither receiver can be reached from another app, and a link can't send anything.

Managing the igor of this machine is something else, kept apart: `src/service`, which the command uses and the Mac
app reaches by running the command (`macos/LocalService.swift`).

## In the background

- A launchd agent of the person's own, written and loaded by `src/service/launchd.ts`: one mechanism for the app,
  the command and a checkout. Not `SMAppService`, which only an app can register, and which ties the job to one
  bundle and its signature. `AssociatedBundleIdentifiers` makes Login Items show it as igor.
- The label is `boo.igor.server` for `~/.igor` and has a hash of the folder for any other `IGOR_HOME`, so a test
  never meets the real one.
- Starts at login = the plist is in `~/Library/LaunchAgents`; otherwise it is in igor's home and launchd is given
  it from there. `settings.startAtLogin` (true by default), changed with `PATCH /api/service`.
- A server that ends with 0 was stopped and stays so; with anything else launchd starts it again. `SIGTERM` (a
  restart, an update, logging out) leaves the VM on, so the assistants' computer is as it was. `igor stop` and the
  app's Stop turn it off, too (`POST /api/service/stop {computer: true}`).
- One server per home (`lock.ts`: a SQLite lock, dropped by the system however the process ends). In the background
  a server waits for the home or its port and says why in `server.json`; in a terminal it says so and exits with 3.
  When nobody chose the port and another program has it, the one in the background takes a free one and saves it.
- The server watches its own files (`server/replaced.ts`), so it doesn't matter who changes them (Sparkle, Homebrew,
  somebody in the Finder): another version in its place, and it starts again from it once nothing is working; the
  app moved, and that one takes over; the app deleted, and it turns the computer off, removes its plist and ends.

## The `igor` command (`src/cli`)

`main.ts` has the client's commands (`ask`, `assistants`, `computer`, `status`, `open`) apart from the managing ones
(`start`, `stop`, `restart`, `logs`, `restore`, `uninstall`). `backup` asks the igor that runs; `restore` works without one. `ask` posts to the assistant's main thread and follows its events
like the web app, with the same reducer; the answer is on stdout, everything else on stderr. Approvals are asked on
the terminal and can be answered anywhere. Text from assistants is printed without control characters. Exit codes:
0 fine, 1 failed, 2 used wrongly, 3 igor isn't running, 130 interrupted.

Over SSH there is no browser to open, so `open` prints a sign-in link (above, "Security") for the browser at the other end,
and the two ports SSH has to forward for it: igor's and the live view's.

In the app it is `Contents/Resources/igor/bin/igor`, a script that runs `server/cli.mjs` on the bundled Bun. The
Homebrew cask links it; without Homebrew, Settings does (`src/service/command.ts`): into the first folder on
everybody's PATH that can be written without a password, else `~/.local/bin`.

## The Mac app (`macos/`)

A small Swift shell around the web app; every screen lives in the web app, and igor runs without it. `App.swift` is
the lifecycle, the menus and the menu bar icon; `Igor.swift` follows whether igor answers; `Connection.swift` is the
client; `Welcome.swift` the page for choosing an igor; `LocalService.swift` runs the `igor` command to start and stop; `Window.swift` the WKWebView and what a
browser would give the page (links to other sites, downloads, file pickers, dialogs, the microphone); `TitleBar.swift`
what makes it the window's own (below); `Look.swift` the cover shown while igor doesn't answer, with the splash; `Install.swift`
moves the app to Applications; `Updates.swift` is Sparkle, which holds an update while `GET /api/service` says this Mac's igor is busy;
`Notices.swift` tells the person what happened while they weren't looking: an assistant waits for their OK, or wrote by
itself. It asks `GET /api/news` (`http/news.ts`) every few seconds, so the service needn't know who listens: what waits for
an OK, what is unread, without the answers to the owner's own turns, and todos whose time has come. What is gone from it was read or answered somewhere. macOS
asks for permission only once there is something to tell.

Nobody may have the app open for weeks, so the server opens it once a day with `--look-for-update` (`lookForUpdates` in
`server/replaced.ts`): nothing shows, and it ends once there is no update or the update is in place.

### Which igor

The choice is in the app's defaults (`igor`): nothing, `here`, or an address. With nothing chosen, an igor that is on this Mac
already (its home has a database, or it runs) is the choice. Otherwise, and when the one that was `here` is gone, the window
asks. Until somebody answers, nothing is started, downloaded or written to `~/.igor`, there's no menu bar icon, and closing the
window quits the app.

- **The question is a page of the web app** (`welcome.html`, `src/web/welcome`), for which no server runs yet. So the shell serves
  it from the web app's files in the bundle, as `igor-app://welcome/`, in a web view of its own. Only that view has the message
  handler the page uses (`src/web/welcome/shell.ts`), and igor's page stays as it was behind it, for who changes their mind.
  **Connect to Another igor…** opens it again, and so does `igor-app://choose`, which only igor's own page may open.
  An igor without assistants says welcome with the same screen, in a browser, too (`/welcome`). Which igor isn't a question there:
  its address was the answer. Who has just set one up in the app goes on at `/new`, which without any assistant is the rest of
  the first run (`src/web/routes/first-run.tsx`): their name, the assistant, apps, where to chat, and a provider. Where they are is
  in the address and what they typed is in the browser (`src/client/remembered.ts`), so a reload or a restart loses nothing.
- **Here**: the app starts igor, and gives the window its key as a cookie. The key is for this Mac's igor only. Cookies don't know
  ports, so it is taken out of the window before that shows another igor with an address on this machine (SSH leads to it).
- **Elsewhere**: what somebody typed is cut down to its origin: https, or http on this machine and private networks. A code from a
  sign-in link is used once by the window, and kept nowhere. Before the window goes there, the app asks `GET /api/service`, and says
  what's wrong if it isn't igor that answers (`Answer` in `Logic.swift`). The phone's app does the same (`src/client/address.ts`), in
  the same words: both are tested with the one list of what may be typed and what may answer, `src/shared/address.json`.
- **Who is there** is told by what only they say: Access by its `WWW-Authenticate` header, which it sends when it's asked with
  `X-Requested-With`, or by the page it leads to; igor by its status, or by the `code` in its 401. Every other 401, 403 or redirect is
  something else, so a wrong address never shows a stranger's page as the sign-in.
- **Following it**: `Igor` asks the same every 30 seconds, with the window's cookies and without following redirects. When Access
  asks who this is, the window goes to igor's address, which leads to the sign-in. When a session ends with the page open, that page
  loads again, and is usually back at once. A 401 of igor's own means over SSH that it takes a new link, and a cover says so. Behind
  Access it means that igor isn't set up for that sign-in, or can't reach Cloudflare to check it for a moment: an open page stays, and a
  cover says it when igor's 401 is all there is. When nobody answers, an open page stays as it is
  and connects again by itself; without one, or when it breaks off or hangs while it loads, there's a cover for that, too.
- **Signing in** happens in the window (`SignIn` in `Logic.swift`): where igor's address leads stays in it until igor's page is there,
  and only then links to other sites go to the browser again. Those pages get nothing from the shell. They are below a title
  bar, which names the site, and the user agent is Safari's, because some sign-ins refuse an app's web view.
- What manages an igor (start, stop, at login, logs, the command) is in the menus only for this Mac's. That one goes on running when
  the window shows another, and an update waits for it.

### The window

There is one interface, the web app; the app has no screens of its own, and the web app has no desktop build. The window has no title bar: the web app goes to its top edge, with the traffic lights in its top bars.
What the two know of each other is this, and a shell for another system would do the same:

- **The shell marks `<html>`** before the first paint, and again when something changes: `data-desktop="mac"`,
  `data-inactive` while another window is in front, and two lengths, `--top-bar` (the height that has the traffic
  lights in its middle) and `--lights` (where they end, `0px` in full screen). They are measured, and divided by the
  zoom. A browser has none of them.
- **The web app adapts in CSS**: `styles.css`, "In the desktop app", and Tailwind's `desktop:` variant. A bar at the top
  of a screen has the class `top-bar`, which makes the room. A page without one, with something else than the app
  under the lights, has `below-lights` (the takeover page).
- **Whatever is in the first `--top-bar` pixels and can't be pressed moves the window**, and a double click there does
  what System Settings says. It's a rule, not a list, so new screens have it, too.
- **The splash is the cover and the page together**: the mark on the cover (`LogoView`) and the page's are in the same place, so one
  becomes the other. Before the page for choosing an igor it draws itself, with the numbers of `.splash` in `styles.css`, and that page
  waits for it. No other start is held up, so there the mark is complete and only fades in.
- **Menu commands go to the page** as a cancelable `igor:command` event (`src/web/lib/desktop.ts`): `sidebar`, `search`
  or a page's address. The page goes there without loading again; if nothing takes an address, the shell loads it.

What can be decided without a window is in `Logic.swift`, tested by `macos/tests/main.swift` as part of `bun run test`.
Building the app, test builds, and trying any of this without meeting a real igor:
[development.md](development.md#build-the-app).

From source, igor is `bun start` in a terminal (the first time, it opens the browser) or `bun igor start` in the background;
with Homebrew's Bun the job uses the path that survives `brew upgrade`.

## The app's folder

`bun app:server` (`scripts/app/build-server.ts`) makes `build/igor`, which igor.app carries as
`Contents/Resources/igor`. It runs on an Apple silicon Mac with nothing installed:

```
bin/            igor (the command), bun, limactl lima colima docker
share/          Lima's templates and guest agent
server/         the server (main.mjs) and the command (cli.mjs) as a few .mjs files (Bun's bundler); no TypeScript, no node_modules
dist/web/       the web app
prompts/ computer/ connectors/    read by the server at run time
plugins/        the list of plugins as it was at this commit, their packs, and the helpers of the built-in ones
plugin-host/    what runs a plugin's code, and its sandbox
version.json    {version, build, commit}
LICENSE THIRD-PARTY-NOTICES
```

It is started with `IGOR_APP=1 IGOR_RESOURCES=<folder> bin/bun server/main.mjs`, with flags that keep Bun from reading the
`bunfig.toml` and `.env` of the folder it starts in or installing anything (`BUN_FLAGS` in `service/install.ts`); `IGOR_APP` (`IS_APP` in
`config.ts`) is the one switch between the app and a checkout. In the app:

- `paths.repo` is that folder. Nothing writes in it and nothing remembers where it is: the app can be
  moved, updated or read-only. `computer/runtime`, which the VM shares, is copied to `~/.igor/runtime`.
- Only the bundled docker, colima and limactl are used, and only published images of the computer:
  when one can't be downloaded igor says so and tries again, it never builds.
- Claude Code and Codex aren't in it; they run inside the computer.

Bun, Lima, Colima and the Docker CLI come from their projects' release files, pinned with checksums in
`scripts/app/deps.ts`. `THIRD-PARTY-NOTICES` has the licence of every npm package whose code is in a
bundle, of the Go libraries inside those programs (`go-licences.txt`, made by `go-licences.ts` when a
version changes), of what is compiled into Bun (`bun-licences.txt`, the same way) and into Matrix's encryption
(`crypto-licences.txt`), and of every language grammar and colour theme in the web app: those come from hundreds of
projects, some of them GPL, so igor has its own list (`src/web/lib/shiki.ts`) and `grammars.ts` checks each one that
ended up in the app. The build stops at a GNU licence: no GPL code goes into the app. The one LGPL part is JavaScriptCore with some of WebCore and tinycc, inside
Bun: it is Bun's own release file, and the notices link to the sources.
