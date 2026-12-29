// An assistant's tools for itself: its own profile (name, description, picture),
// the owner's name and timezone, and action cards that point the owner to a place in the app.
// All are igor-internal writes (no approval). Descriptions are part of the prompt: short and exact.
import fs from 'node:fs'
import type { Agent } from '@shared/types'
import type { UpdateAgentInput } from '@shared/api'
import type { Services } from '../services'
import { bus } from '../bus'
import { checkLocalFile } from '../connectors/common'
import { OwnerProfileError, ownerName, patchOwnerProfile } from '../owner'
import { mimeForFile } from '../agents/agents'
import { TOOL_ACTION_KINDS } from '@shared/types'
import { BRAIN_IDS, normalizeAction } from './action'
import { errorResult, text, USER_SOURCES, type ToolDef } from './types'

const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e))

/** Up to five plugins with a word of `wanted` in their name, or in what they are. */
export function similar<C extends { id: string; name: string; description: string }>(wanted: string, all: C[]): C[] {
  const words = wanted
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((w) => w.length > 2)
  const hits = (text: string) => words.filter((w) => text.toLowerCase().includes(w)).length
  return all
    .map((c) => ({ c, n: 2 * hits(`${c.id} ${c.name}`) + hits(c.description) }))
    .filter((x) => x.n)
    .sort((a, b) => b.n - a.n)
    .slice(0, 5)
    .map((x) => x.c)
}

export function selfTools(s: Services, agent: Agent): ToolDef[] {
  return [
    {
      name: 'update_profile',
      origin: 'igor',
      effect: 'write',
      description:
        'Change your own name, one-line description or picture; the owner sees it at once. avatar: {"file": "/absolute/path.png"} (square; one you draw is made in your computer), or null for just your initial.',
      inputSchema: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'Your name (up to 60 characters).' },
          description: { type: 'string', description: 'One line on what you do (up to 300 characters).' },
          avatar: {
            type: ['object', 'null'],
            properties: { file: { type: 'string', description: 'PNG, JPEG, GIF or WebP' } },
            required: ['file'],
            additionalProperties: false,
          },
        },
        additionalProperties: false,
      },
      describe: (a) => `Update profile${a?.name ? `: ${String(a.name).slice(0, 60)}` : ''}`,
      async run(args) {
        const patch: UpdateAgentInput = {}
        const said: string[] = []
        if (args?.name !== undefined) {
          const name = String(args.name ?? '').trim()
          if (!name) return errorResult('name is empty.')
          if (name.length > 60) return errorResult('name is too long (60 characters max).')
          patch.name = name
          said.push(`name: ${name}`)
        }
        if (args?.description !== undefined) {
          const d = String(args.description ?? '').trim()
          if (d.length > 300) return errorResult('description is too long (300 characters max).')
          patch.description = d
          said.push('description')
        }
        if (args && 'avatar' in args) {
          const av = args.avatar
          if (av === null) {
            patch.avatar = null
            said.push('picture removed')
          } else if (av && typeof av === 'object' && typeof av.file === 'string') {
            let real: string
            try {
              real = checkLocalFile(av.file, 5_000_000)
            } catch (e) {
              return errorResult(errMsg(e))
            }
            const mime = mimeForFile(real)
            if (!mime) return errorResult('The picture must be a PNG, JPEG, GIF or WebP file.')
            patch.avatar = `data:${mime};base64,${fs.readFileSync(real).toString('base64')}`
            said.push('new picture')
          } else return errorResult('avatar must be {"file": "/path"} or null.')
        }
        if (!said.length) return errorResult('Nothing to change: give a name, description or avatar.')
        try {
          await s.agents.update(agent.id, patch, { by: 'agent' })
        } catch (e) {
          return errorResult(errMsg(e))
        }
        return text(`Saved (${said.join(', ')}). The owner sees it now.`)
      },
    },
    {
      name: 'set_owner_profile',
      origin: 'igor',
      effect: 'write',
      description:
        "Save the name the owner wants to be called, or their timezone (IANA, like Europe/Madrid; it's already set: change it only when they mention another). Anything else about them goes in memory.",
      inputSchema: {
        type: 'object',
        properties: {
          name: { type: 'string' },
          timezone: { type: 'string' },
        },
        additionalProperties: false,
      },
      describe: (a) => `Save your profile${a?.name ? `: ${String(a.name).slice(0, 60)}` : ''}`,
      async run(args) {
        const input: { name?: string; timezone?: string } = {}
        for (const k of ['name', 'timezone'] as const) if (typeof args?.[k] === 'string') input[k] = args[k]
        if (!Object.keys(input).length) return errorResult('Nothing to save: give a name or a timezone.')
        if (input.timezone !== undefined && !input.timezone.trim()) return errorResult('timezone is empty.')
        try {
          patchOwnerProfile(input)
        } catch (e) {
          return errorResult(e instanceof OwnerProfileError ? e.message : errMsg(e))
        }
        bus.publish({ type: 'profile.changed' })
        return text(`Saved the owner's ${Object.keys(input).join(', ')}.`)
      },
    },
    {
      name: 'show_action',
      origin: 'igor',
      effect: 'write',
      description:
        'Put a card in the chat with a button that opens a place in igor, where the owner does the rest: open_connector (target: a plugin, by id or name), add_connector (the plugins; target: what to look for, one word like "calendar"), sign_in_brain (target: claude or chatgpt), and the others. When a plugin would help, show it right away instead of asking whether to; speak of “the card”, not of where it is.',
      inputSchema: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: TOOL_ACTION_KINDS },
          target: { type: 'string' },
          title: { type: 'string', description: 'A few words, up to 60 characters ("Connect your calendar").' },
          note: { type: 'string', description: 'Optional line under the title, up to 160 characters.' },
        },
        required: ['action', 'title'],
        additionalProperties: false,
      },
      describe: (a) => `Show a card: ${String(a?.title ?? '').slice(0, 60)}`,
      async run(args, ctx) {
        // a card is for somebody who is there; a turn they didn't start says it in words
        if (!USER_SOURCES.has(ctx.trigger)) return errorResult(`Cards only show in a turn that ${ownerName()} started. Say it in words with send_to_user.`)
        const part = normalizeAction(args)
        if (typeof part === 'string') return errorResult(part)
        if (part.action === 'open_connector' && part.target) {
          const c = await s.connectors.get(part.target).catch(() => null)
          if (!c) {
            const near = similar(String(args.target), [...(await s.connectors.list()), ...(await s.connectors.plugins())])
            return errorResult(`No plugin "${String(args.target).trim()}".${near.length ? ` Close to it (id: name): ${near.map((x) => `${x.id}: ${x.name}`).join(', ')}.` : ''}`)
          }
        }
        if (part.action === 'sign_in_brain' && part.target && !(BRAIN_IDS as readonly string[]).includes(part.target)) return errorResult('target must be claude or chatgpt.')
        return text(`The card “${part.title}” is in the chat. What they should know with it goes in a send_to_user.`)
      },
    },
  ]
}
