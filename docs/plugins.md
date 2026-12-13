# Write a plugin

A plugin gives assistants something they can't reach yet: a service, a feed, a thing at home. It's a folder with a file that says
what it is, an icon, and one of these:

| | When | What you write |
|---|---|---|
| **server** | the service has its own [MCP](https://modelcontextprotocol.io) server | no code |
| **code** | it has an API, or a page with data | one TypeScript file, with a function per tool |
| **skills** | assistants only need to know how to do something | Markdown |

You need a Mac, [Bun](https://bun.sh) 1.4.5 or newer, and a GitHub account. You don't need an account with Claude or ChatGPT.

- [Start](#start)
- [Say what it is](#say-what-it-is)
- [Write its tools](#write-its-tools)
- [Try it](#try-it)
- [Get it into the list](#get-it-into-the-list)
- [A service with its own server](#a-service-with-its-own-server)
- [All there is in igor.json](#all-there-is-in-igorjson)
- [What code can do](#what-code-can-do)
- [Rules](#rules)

## Start

Fork igor, and make a plugin in the folder `plugins/`. This one tells assistants when there are public holidays:

```sh
gh repo fork DaniGuardiola/igor --clone
cd igor
bun install
bun plugins new holidays code
```

The folder is going to be a repository of your own:

```sh
cd plugins/holidays
git init -b main
gh repo create igor-holidays --public --source .
gh repo license view mit > LICENSE
cd ../..
```

Put the year and your name in `LICENSE`. Besides MIT, BSD, ISC, Apache-2.0 and MPL-2.0 will do.

The id (`holidays`) is for good: small letters and digits, no longer than 24.

## Say what it is

`plugins/holidays/igor.json`:

```json
{
  "id": "holidays",
  "version": "1.0.0",
  "api": 1,
  "name": "Holidays",
  "about": "Public holidays at home and elsewhere.",
  "category": "calendar",
  "via": "Nager.Date",
  "noun": "the holidays",
  "try": "When’s the next long weekend?",
  "hosts": ["date.nager.at"],
  "fields": {
    "country": { "label": "Your country", "placeholder": "Portugal" }
  },
  "tools": {
    "year": { "effect": "read", "said": ["Looking up holidays", "Looked up holidays"] }
  }
}
```

- `about` is its line in the list. A phone has room for about 45 characters.
- `hosts` are the only names its code can reach.
- `fields` are asked for when somebody connects it. Leave them out if there's nothing to ask.
- `tools` says what each tool does, which decides when igor asks first:

| | For | igor asks first |
|---|---|---|
| `read` | looking something up | never |
| `write` | changing something of the owner's | never |
| `external` | what somebody else sees: a message, a comment | unless they just asked for it |
| `money` | paying | always |
| `destructive` | what can't be undone | always |

`icon.svg` is square and no bigger than 10 KB, with nothing in it but shapes.

## Write its tools

`plugins/holidays/index.ts`:

```ts
import { definePlugin, tool, z } from 'igor/plugin'

async function get(path: string, signal: AbortSignal) {
  const res = await fetch(`https://date.nager.at/api/v3/${path}`, { signal })
  if (!res.ok) throw new Error(`Nager.Date answered ${res.status}. Try again in a moment.`)
  return res.json()
}

async function find(country: string, signal: AbortSignal) {
  const all: { countryCode: string; name: string }[] = await get('AvailableCountries', signal)
  const is = all.find((c) => [c.name, c.countryCode].some((x) => x.toLowerCase() === country.trim().toLowerCase()))
  if (!is) throw new Error(`There’s no “${country}” in the list.`)
  return is
}

export default definePlugin({
  async connect({ values, signal }) {
    const home = await find(values.country, signal)
    return { account: home.name }
  },
  tools: {
    year: tool({
      about: 'The public holidays of a year, at home or in another country.',
      input: {
        year: z.number().int(),
        country: z.string().optional().describe('In English, or its two letters; none: at home'),
      },
      async run({ year, country }, { values, signal }) {
        const { countryCode, name } = await find(country ?? values.country, signal)
        const days: any[] = await get(`PublicHolidays/${year}/${countryCode}`, signal)
        return { country: name, days: days.map((d) => ({ date: d.date, name: d.name, there: d.localName, onlyIn: d.counties ?? undefined })) }
      },
    }),
  },
})
```

- **`about` is for the model**, as are the `.describe(…)` of the input: say what it does, when to use it, and what to mind. Short is better.
- **Return what's useful**, not all an API sends: every word of it takes room in the conversation.
- **Throw what helps.** `connect` runs when somebody connects it, and what it throws is shown to them, above the fields, to try again.
  What a tool throws is what the assistant reads.
- **Names matter.** An assistant gets a tool as `holidays_year`. When somebody has many plugins, Claude and ChatGPT first see only the
  names, and look up the rest when they need it.

`index.test.ts` beside it is optional. It runs when the plugin is checked, without internet, so it brings its own `fetch`:

```ts
import { test } from 'node:test'
import assert from 'node:assert/strict'
import plugin from './index'

const igor = { values: { country: 'Portugal' }, owner: { name: 'Sam', timezone: 'Europe/Lisbon' }, dir: '/', signal: new AbortController().signal }

test('the holidays at home', async (t) => {
  t.mock.method(globalThis, 'fetch', async (url: string) =>
    Response.json(url.endsWith('AvailableCountries') ? [{ countryCode: 'PT', name: 'Portugal' }] : [{ date: '2026-01-01', name: 'New Year’s Day', localName: 'Ano Novo', counties: null }]),
  )
  const { days } = (await plugin.tools!.year.run({ year: 2026 }, igor)) as any
  assert.deepEqual(days, [{ date: '2026-01-01', name: 'New Year’s Day', there: 'Ano Novo', onlyIn: undefined }])
})
```

## Try it

```sh
bun plugins check holidays   # the rules below, whether it starts, and its tests
bun plugins try              # an igor of its own, in your browser
```

That igor is for trying plugins: it knows nothing of the one you use, and has no computer and no account. Connect
your plugin under **Plugins**, and tell Juniper which tool to use, with what:

```
use holidays_year {"year": 2026}
```

Juniper isn't real: they only do as they're told, and show what came back.

What you save is there at once. The terminal says when it isn't, because it doesn't start any more, and when your code wanted a host that
isn't in `hosts`. After a change that lets it do more, its page has a button to update it, as it will for everybody else.

To see what a real assistant makes of it, run igor [from source](development.md#run-it-from-source): it has every folder in `plugins/`,
too.

## Get it into the list

1. Check it once more, commit and push. A `README.md` is welcome; besides that, only `.ts` files and `skills/` can be in the folder.

   ```sh
   bun plugins check holidays
   cd plugins/holidays
   git add . && git commit -m "Holidays 1.0.0" && git push -u origin main
   cd ../..
   ```

2. Have igor write its entry, which names exactly this commit. It starts from what's in igor today:

   ```sh
   git fetch upstream
   git switch --no-track -c holidays-1.0.0 upstream/main
   bun install
   bun plugins entry <you>/igor-holidays@$(git -C plugins/holidays rev-parse HEAD)
   ```

3. Open a pull request with that one file:

   ```sh
   git add registry/holidays.json
   git commit -m "Holidays 1.0.0"
   gh pr create
   ```

A person reads the code and merges it. A few minutes later every igor has it in its list, with your name on it.

**A new version** goes the same way: raise `version` and do all three again, with the new number. It reaches everybody who has the
plugin by itself. If it can do more than before (a new host, a tool that sends something), they're asked first.

**A plugin can be pulled** when it turns out to do harm. It then stops everywhere, and its owners are told why.

A plugin in a folder of a bigger repository works, too: `<you>/<repo>@<commit>:<folder>`.

## A service with its own server

If the service runs an MCP server, the plugin is only `igor.json` and an icon. `bun plugins new acme server` starts one:

```json
{
  "id": "acme",
  "version": "1.0.0",
  "api": 1,
  "name": "Acme",
  "about": "Projects and their files.",
  "category": "work",
  "try": "What’s new in my projects?",
  "server": { "url": "https://mcp.acme.example/mcp" },
  "oauth": {},
  "tools": {
    "search": "read",
    "create-project": { "effect": "write", "said": ["Making a project", "Made a project"] },
    "comment": { "effect": "external", "line": "Comment: {body}" },
    "delete-project": { "effect": "destructive", "said": ["Deleting a project", "Deleted a project"] },
    "send-feedback": "off"
  }
}
```

`bun plugins probe acme` asks the server what it wants: nothing, a key, or a sign-in, and whether igor can sign in there.

- **A sign-in on the service's page** is `"oauth": {}`. igor does all of it.
- **A service that igor can't register itself at** takes an app you register there: its public client ID goes in `clientId`. With
  `"device": true` the owner types a code on the service's page instead of being sent back to igor, which needs no secret and works from
  every device. The service has to support that (the probe says so):

  ```json
  "oauth": { "device": true, "clientId": "your-client-id", "scope": "read" },
  ```

- **A key** is a field, and goes into a header:

  ```json
  "server": { "url": "https://mcp.acme.example/mcp", "headers": { "Authorization": "Bearer {key}" } },
  "fields": { "key": { "label": "API key", "kind": "secret" } },
  "link": { "label": "Get a key", "url": "https://acme.example/settings/keys" }
  ```

- **List its tools**, all you know of, by the names the server gives them. One that isn't listed goes by what the server says about it, and
  asks every time when it says nothing. `off` is for what assistants don't need.

It has to be the service's own server, or one at an address the owner types.

## All there is in igor.json

| | |
|---|---|
| `id`, `version`, `api` | `version` is like `1.2.0`; `api` is `1` |
| `name` | up to 30 characters |
| `about` | one line, up to 60 |
| `category` | `mail` `calendar` `chat` `notes` `files` `work` `home` `money` `health` `travel` `media` `other` |
| `unofficial` | `true` when it uses the service in a way its maker doesn't offer |
| `via` | "Through …" on its page, when that isn't its name |
| `noun` | "Searched …" in the chat, when that isn't its name |
| `try` | a first thing to ask |
| `again` | what connecting it once more is for, like "Add or renew a bank". Without it, "Use another account", or "Change…" when it has `fields` |
| `hosts` | it has code, and up to 10 names it can reach, over https |
| `server` | `url` and `headers` of an MCP server, with `{field}` for what the owner typed |
| `oauth` | sign in on the service's page. `scope`: what to ask for. `params`: more for the address of the sign-in page. `own: true`: the owner brings a client ID and secret. `clientId`: one you registered. `device: true`: with that and a code |
| `fields` | up to one step of questions: `label`, `kind` (`text`, `secret` or `file`), `placeholder`, `help` |
| `link` | a button beside them: `label`, `url` |
| `tools` | by name: an effect, `"off"`, or `effect` with more: `label` (what its page calls it), `said` (how the chat calls it, while and after), `line` (what the owner is asked, with `{argument}`s; without it, what `said` says), `about` (instead of the server's own description). One that asks first needs `said` or `line` |
| `watch` | for code: `what` it notices ("new holiday"), `every` how many seconds, and what one can `match` on |

The exact rules are in [`src/shared/plugin.ts`](../src/shared/plugin.ts).

## What code can do

Everything comes from `igor/plugin`, and [`src/plugin/index.ts`](../src/plugin/index.ts) is all of it. `definePlugin` takes:

| | |
|---|---|
| `tools` | each with `about`, `input` ([zod](https://zod.dev)) and `run(input, igor)` |
| `connect(igor)` | for what `fields` can't do: it can `ask` more, offer choices, and wait `until` something is done elsewhere |
| `check(igor)` | whether the sign-in still works, and whose it is. It runs after connecting and for "Check again" |
| `disconnect(igor)` | sign out there |
| `watch(since, igor)` | what's new since the last look. It's only called while an assistant waits for something |

`igor` has `values` (what was typed, and what `connect` and `check` return as `values`), `owner` (`name`, `timezone`), `dir` (a folder to
keep things in) and `signal` (pass it on to `fetch`).

`connect` and `check` return an account: `account` (as whom), `extra` (one more thing worth a line), `values`, and `ends` when the sign-in
runs out some day. igor then tells the owner a week before.

Throw `SignedOut` when the service doesn't let the owner in any more. The plugin's page then says so, with a button to sign in again.

Good ones to read: [`weather`](../plugins/weather), which is small, and [`bank`](../plugins/bank), which uses all of it.

**Skills** are for what a model wouldn't know by itself, like the order in which your service wants things done:
`skills/<name>/SKILL.md`, which starts with

```
---
name: plan-a-trip
description: How to plan a trip around holidays. Read it before you suggest dates.
---
```

## Rules

`bun plugins check` knows most of them.

- It does what its `igor.json` says, and nothing else. It sends nothing anywhere that the owner didn't ask for.
- Code runs in a sandbox: it can't read the Mac's files, start programs, or reach a name that isn't in `hosts`.
- It's readable: no packages from npm, no minified code, no line over 500 characters. It can import `igor/plugin`, its own files, and
  `node:` `crypto`, `buffer`, `path`, `fs`, `url`, `util` and `zlib`.
- No more than 60 files and 400 KB, all text.
- Its name and id can't be taken for another plugin's, or a brand's that it isn't for.
- What needs an app or a program on the Mac can't be a plugin. An [MCP server of your own](connectors.md#your-own) can do that.
