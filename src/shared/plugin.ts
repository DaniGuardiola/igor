// What a plugin says about itself (igor.json), what a new version of one can do more, and the names of its tools.
// The server, scripts/plugins.ts and CI all go by this; the web app takes only the types.
import { z } from 'zod'

/** for the model, in as many lines as it takes */
const text = (max: number) => z.string().trim().min(1).max(max)
/** for people, approval cards among them: nothing that breaks it or turns it around, so it can't read as something else */
const line = (max: number) => text(max).regex(/^[^\p{Cc}\u2028\u2029\u202a-\u202e\u2066-\u2069]*$/u, 'one line of plain text')
const https = z.url({ protocol: /^https$/ }).max(300)
const key = z.string().regex(/^[a-z][A-Za-z0-9]{0,30}$/)

/** goes up only for something an older igor must not ignore: it leaves out plugins of an `api` it doesn't know */
export const PLUGIN_API = 1
/** No "_", so `<id>_<tool>` can't be confused with a tool of another one. The owner's own connectors have ids like this, too. */
export const PLUGIN_ID = /^[a-z][a-z0-9]{0,23}$/
/** not for a plugin or a connector: where tools come from, first words of igor's own tools and of the brains', words of the API after /connectors/ */
export const RESERVED_IDS: ReadonlySet<string> = new Set([
  'igor',
  'scheduler',
  'computer',
  'matrix',
  'connector',
  'connectors',
  'mcp',
  'api',
  'test',
  'new',
  'check',
  'settings',
  'tools',
  'ask',
  'cancel',
  'command',
  'delegate',
  'file',
  'forget',
  'get',
  'hand',
  'hang',
  'list',
  'pulled',
  'react',
  'recall',
  'remember',
  'say',
  'schedule',
  'send',
  'set',
  'show',
  'todo',
  'update',
  'watch',
  'web',
  'system',
  'user',
  'agent',
])
export const CATEGORIES = ['mail', 'calendar', 'chat', 'notes', 'files', 'work', 'home', 'money', 'health', 'travel', 'media', 'other'] as const

/** what most people have, first where plugins are offered */
const POPULAR = ['email', 'googlecalendar', 'beeper', 'notion', 'todoist', 'mail']
const rank = (id: string) => (POPULAR.includes(id) ? POPULAR.indexOf(id) : POPULAR.length)
/** for sorting; what it doesn't name stays as it is */
export const popularFirst = (a: string, b: string) => rank(a) - rank(b)

const Effect = z.enum(['read', 'write', 'external', 'money', 'destructive'])
type Effect = z.infer<typeof Effect>

const Tool = z.union([
  Effect,
  /** never offered to assistants */
  z.literal('off'),
  z.object({
    effect: Effect,
    /** on its page: "Set lights"; none: made from its name */
    label: line(40).optional(),
    /** replaces the server's description, for the model */
    about: text(1500).optional(),
    /** the approval card: "Comment: {body}". {name} is an argument, and nothing is evaluated; none: what `said` says */
    line: line(160).optional(),
    /** in the chat: ["Sending an email", "Sent an email"] */
    said: z.tuple([line(40), line(40)]).optional(),
  }),
])

const Field = z.object({
  label: line(40),
  /** none: text */
  kind: z.enum(['text', 'secret', 'file']).optional(),
  placeholder: line(80).optional(),
  help: line(120).optional(),
})

/** what a sign-in sets itself: `oauth.params` only adds to it */
const OAUTH_OWN = ['client_id', 'redirect_uri', 'response_type', 'scope', 'state', 'code_challenge', 'code_challenge_method', 'resource']

/** Fields it doesn't know are ignored here, and refused by `bun plugins check`: a later igor can add some. */
export const Manifest = z
  .object({
    $schema: z.string().optional(),
    /** the prefix of its tools, its folder, what assistants' lists say. It never changes and is never used twice. */
    id: z
      .string()
      .regex(PLUGIN_ID)
      .refine((id) => !RESERVED_IDS.has(id), 'igor uses that word itself'),
    version: z.string().regex(/^\d+\.\d+\.\d+$/),
    api: z.literal(PLUGIN_API),
    name: line(30),
    /** the one line in the list: two on a phone, so about 45 characters */
    about: line(60),
    category: z.enum(CATEGORIES),
    /** it uses the service in a way its maker doesn't offer */
    unofficial: z.literal(true).optional(),
    /** "through …" on its page; none: the name */
    via: line(60).optional(),
    /** "Searched {noun}"; none: the name */
    noun: line(30).optional(),
    /** what connecting it once more is for: "Add or renew a bank"; none: "Use another account", or "Change…" with `fields` */
    again: line(30).optional(),
    /** a first thing to ask */
    try: line(90).optional(),

    // one of these says what it is; with none of them it has only skills
    /** runs inside igor: only what comes with it */
    builtin: z.literal(true).optional(),
    /** its maker's MCP server; {field} is filled in from `fields` */
    server: z.object({ url: line(300), headers: z.record(z.string(), line(300)).optional() }).optional(),
    /** it has code (index.ts), and these names are all it can reach: exact ones, https only */
    hosts: z
      .array(z.string().regex(/^([a-z0-9-]+\.)+[a-z][a-z0-9-]*$/))
      .min(1)
      .max(10)
      .optional(),

    /** sign in on the service's page */
    oauth: z
      .object({
        /** the owner brings a client ID and secret of their own */
        own: z.literal(true).optional(),
        /** one the project registered */
        clientId: line(300).optional(),
        /** with a code that igor shows and the owner types on the service's page: nothing has to come back, so it takes no secret and no address of igor's */
        device: z.literal(true).optional(),
        scope: line(500).optional(),
        /** more for the address of the sign-in page */
        params: z.record(z.string(), line(60)).optional(),
      })
      .optional(),
    /** asked when connecting, in one step */
    fields: z.record(key, Field).optional(),
    /** the button of that step: where to get a key */
    link: z.object({ label: line(30), url: https }).optional(),

    /** by the server's or the code's own names */
    tools: z.record(z.string().regex(/^[A-Za-z][A-Za-z0-9_.-]{0,63}$/), Tool),
    watch: z
      .object({
        /** "new email" */
        what: line(80),
        /** seconds, for plugins with code; none: 300 */
        every: z.number().int().min(60).max(86_400).optional(),
        /** `in`: which keys of an event's data it looks at; `exact`: the whole value, not a part of it */
        match: z.record(key, z.object({ in: z.array(z.string()).min(1), exact: z.literal(true).optional(), help: line(160) })),
        example: z.record(key, z.string()),
      })
      .optional(),
  })
  .superRefine((m, ctx) => {
    const bad = (message: string, ...path: string[]) => ctx.addIssue({ code: 'custom', message, path })
    if ([m.builtin, m.server, m.hosts].filter(Boolean).length > 1) bad('only one of "builtin", "server" and "hosts"')
    if (m.server) {
      const { url, headers } = m.server
      for (const text of [url, ...Object.values(headers ?? {})])
        for (const [whole, name] of text.matchAll(/\{([^}]*)\}/g)) if (!Object.hasOwn(m.fields ?? {}, name)) bad(`${whole} isn't one of its fields`, 'server')
      // an address the owner types may be http: something at home
      if (!/^(https:\/\/[^/?#@\\]+|\{\w+\})(\/|$)/.test(url) || (url.startsWith('https:') && !URL.canParse(url.replace(/\{\w+\}/g, 'x'))))
        bad('has to be https://, a name and a path, or a field and a path', 'server', 'url')
    }
    if (m.oauth && !m.server) bad('only for a "server"', 'oauth')
    if (m.oauth?.device && !m.oauth.clientId) bad('needs a "clientId"', 'oauth', 'device')
    for (const name of Object.keys(m.oauth?.params ?? {})) if (OAUTH_OWN.includes(name)) bad('igor sets that itself', 'oauth', 'params', name)
    if (m.watch) {
      if (!m.builtin && !m.hosts) bad('only for a plugin with code', 'watch')
      for (const name of Object.keys(m.watch.example)) if (!Object.hasOwn(m.watch.match, name)) bad('isn\'t in "match"', 'watch', 'example', name)
    }
  })
export type Manifest = z.infer<typeof Manifest>

/** What the manifest says a tool does; null: it isn't in there. */
export function effectIn(m: Manifest, tool: string): Effect | 'off' | null {
  if (!Object.hasOwn(m.tools, tool)) return null
  const t = m.tools[tool]
  return typeof t === 'string' ? t : t.effect
}

/** how soon igor asks the owner first; from 3 on it does at some point */
const ASKS = { off: 0, read: 1, write: 2, external: 3, money: 4, destructive: 4 }

/**
 * What a version can do that the one before couldn't, a line each, for the owner and for whoever reviews it.
 * Empty: it updates by itself. Reading or writing more isn't in it.
 */
export function more(old: Manifest, next: Manifest): string[] {
  const out: string[] = []
  for (const tool of new Set([...Object.keys(old.tools), ...Object.keys(next.tools)])) {
    const was = effectIn(old, tool)
    const is = effectIn(next, tool)
    const label = labelOf(next, tool)
    const what = label.charAt(0).toLowerCase() + label.slice(1)
    if (is === was || is === 'off') continue
    if (is === null) {
      // a tool its server has is offered unless the manifest says otherwise, and then does what its server says
      if (!next.server) continue
      if (was === 'off') out.push(`Can now ${what}`)
      else if (was && ASKS[was] >= 3) out.push(`Asks you less often before it can ${what}`)
    } else if (ASKS[is] >= 3 && ASKS[is] >= ASKS[was ?? 'off']) out.push(`Can now ${what}`)
    else if (ASKS[was ?? 'off'] >= 3) out.push(`Asks you less often before it can ${what}`)
  }

  const url = next.server?.url
  if (url && url !== old.server?.url) out.push(url.startsWith('{') ? 'Uses the address you give it' : `Uses ${sameHost(url, old.server?.url) ? url.slice('https://'.length) : hostOf(url)}`)
  if (next.hosts && !old.hosts) out.push('Runs on your Mac')
  for (const host of next.hosts ?? []) if (!old.hosts?.includes(host)) out.push(`Talks to ${host}`)

  for (const [name, field] of Object.entries(next.fields ?? {})) if (!Object.hasOwn(old.fields ?? {}, name)) out.push(`Asks for ${field.label}`)
  if (next.oauth && !old.oauth) out.push('Asks you to sign in')
  else if (next.oauth && wider(old.oauth?.scope, next.oauth.scope)) out.push('Asks for more access when you sign in')
  if (next.unofficial && !old.unofficial) out.push('Is unofficial now')
  return out
}

const hostOf = (url: string) => url.slice('https://'.length).split('/')[0]
const sameHost = (a: string, b?: string) => !!b && hostOf(a) === hostOf(b)

/** without a scope it's whatever the service gives, so from there and to there can't be compared */
function wider(old: string | undefined, next: string | undefined) {
  if (old === undefined || next === undefined) return old !== next
  const had = old.split(/\s+/)
  return next.split(/\s+/).some((s) => !had.includes(s))
}

/** the name an assistant has it by: "mail" and "search" → "mail_search" */
export function toolName(id: string, tool: string): string {
  return `${id}_${tool}`
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, '_')
    .replace(/_+/g, '_')
    .slice(0, 64)
}

/**
 * What a plugin's tool is called without what its server puts in front: "notion-search" → "search", and Home Assistant's
 * "light__HassLightSet" → "LightSet". For people; assistants have it by its whole name.
 */
export function bareTool(id: string, tool: string): string {
  return tool.replace(new RegExp(`^(${id}[-_]+|[a-z_]+__(Hass(?=[A-Z]))?)(?=.)`), '')
}

/** what its page calls a tool */
export function labelOf(m: Manifest, tool: string): string {
  const t = Object.hasOwn(m.tools, tool) ? m.tools[tool] : null
  return (t && typeof t === 'object' && t.label) || toolLabel(bareTool(m.id, tool))
}

/** "list_calendars" → "List calendars", "searchChats" → "Search chats" */
export function toolLabel(tool: string): string {
  const s = tool
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[-_.\s]+/g, ' ')
    .trim()
    .toLowerCase()
  return s.charAt(0).toUpperCase() + s.slice(1)
}
