// An assistant's tools for itself: its own profile (name, description, picture), its instructions,
// the owner's profile, finishing setup, and action cards that point the owner to a place in the app.
// All are igor-internal writes (no approval). Descriptions are part of the prompt: short and exact.
import fs from 'node:fs'
import type { Agent } from '@shared/types'
import type { UpdateAgentInput } from '@shared/api'
import type { Services } from '../services'
import { bus } from '../bus'
import { checkLocalFile } from '../connectors/common'
import { OwnerProfileError, ownerName, patchOwnerProfile } from '../owner'
import { mimeForFile } from '../agents/agents'
import { SvgError, sanitizeSvg } from '../agents/svg'
import { ACTION_KINDS } from '@shared/types'
import { BRAIN_IDS, normalizeAction } from './action'
import { errorResult, text, type ToolDef } from './types'

export const INSTRUCTIONS_MAX = 20_000
const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e))

export function selfTools(s: Services, agent: Agent): ToolDef[] {
  const tools: ToolDef[] = [
    {
      name: 'update_profile',
      origin: 'igor',
      effect: 'write',
      quiet: true,
      description:
        'Change your own name, one-line description or picture; the owner sees it at once. avatar: {"svg": "<svg …>"} to draw your picture (simple and friendly: bold shapes and colours on a square viewBox, no text), {"file": "/absolute/path.png"} for an image file igor has, or null for just your initial.',
      inputSchema: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'Your name (up to 60 characters).' },
          description: { type: 'string', description: 'One line on what you do (up to 300 characters).' },
          avatar: {
            type: ['object', 'null'],
            properties: { svg: { type: 'string', description: 'SVG markup, up to 64 KB.' }, file: { type: 'string', description: 'Absolute path of a PNG, JPEG, GIF, WebP or SVG.' } },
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
        let kind: 'drawn' | 'uploaded' = 'drawn'
        if (args && 'avatar' in args) {
          const av = args.avatar
          if (av === null) {
            patch.avatar = null
            said.push('picture removed')
          } else if (av && typeof av === 'object' && typeof av.svg === 'string') {
            try {
              patch.avatar = `data:image/svg+xml;base64,${Buffer.from(sanitizeSvg(av.svg)).toString('base64')}`
            } catch (e) {
              return errorResult(e instanceof SvgError ? e.message : `That SVG didn't work: ${errMsg(e)}`)
            }
            said.push('new picture')
          } else if (av && typeof av === 'object' && typeof av.file === 'string') {
            let real: string
            try {
              real = checkLocalFile(av.file, 5_000_000)
            } catch (e) {
              return errorResult(errMsg(e))
            }
            const mime = mimeForFile(real)
            if (!mime) return errorResult('The picture must be a PNG, JPEG, GIF, WebP or SVG file.')
            patch.avatar = `data:${mime};base64,${fs.readFileSync(real).toString('base64')}`
            kind = 'uploaded'
            said.push('new picture')
          } else return errorResult('avatar must be {"svg": "…"}, {"file": "/path"} or null.')
        }
        if (!said.length) return errorResult('Nothing to change: give a name, description or avatar.')
        try {
          await s.agents.update(agent.id, patch, { by: 'agent', avatarKind: kind })
        } catch (e) {
          return errorResult(errMsg(e))
        }
        // while setting up: once there's a name, the next step is finish_setup (models tend to forget it)
        const now = s.agents.get(agent.id)
        const nudge =
          now?.setup && !now.setupReady && now.name.trim()
            ? ownerName('')
              ? ' You have a name now: call finish_setup, then tell them they can tap Done.'
              : " You have a name now. You don't know the owner's name yet: ask what to call them (set_owner_profile) before you call finish_setup."
            : ''
        return text(`Saved (${said.join(', ')}). The owner sees it now.${nudge}`)
      },
    },
    {
      name: 'update_instructions',
      origin: 'igor',
      effect: 'write',
      quiet: true,
      description:
        'Replace your instructions (your AGENTS.md: role, what good looks like, voice) with a new full version. Written about you in second person, naming no one. Read them first in your system prompt; keep what still applies.',
      inputSchema: {
        type: 'object',
        properties: { instructions: { type: 'string', description: `The whole new text, markdown, up to ${INSTRUCTIONS_MAX} characters.` } },
        required: ['instructions'],
        additionalProperties: false,
      },
      describe: () => 'Update instructions',
      async run(args) {
        const body = String(args?.instructions ?? '').trim()
        if (!body) return errorResult('instructions are empty.')
        if (body.length > INSTRUCTIONS_MAX) return errorResult(`instructions are too long (${INSTRUCTIONS_MAX} characters max).`)
        try {
          await s.agents.update(agent.id, { instructions: body }, { by: 'agent' })
        } catch (e) {
          return errorResult(errMsg(e))
        }
        return text('Instructions saved. They apply from your next conversation; follow them from now on.')
      },
    },
    {
      name: 'set_owner_profile',
      origin: 'igor',
      effect: 'write',
      quiet: true,
      description:
        "Save the owner's profile, shared by all their assistants: the name they want to be called, their timezone (IANA, like Europe/Madrid; it's already set: don't ask about it, and change it only when they mention another) and about (the full About text; it replaces what's there, so keep what still applies).",
      inputSchema: {
        type: 'object',
        properties: {
          name: { type: 'string' },
          timezone: { type: 'string' },
          about: { type: 'string' },
        },
        additionalProperties: false,
      },
      describe: (a) => `Save your profile${a?.name ? `: ${String(a.name).slice(0, 60)}` : ''}`,
      async run(args) {
        const input: { name?: string; timezone?: string; about?: string } = {}
        for (const k of ['name', 'timezone', 'about'] as const) if (typeof args?.[k] === 'string') input[k] = args[k]
        if (!Object.keys(input).length) return errorResult('Nothing to save: give a name, timezone or about.')
        if (input.timezone !== undefined && !input.timezone.trim()) return errorResult('timezone is empty.')
        try {
          patchOwnerProfile(input)
        } catch (e) {
          return errorResult(e instanceof OwnerProfileError ? e.message : errMsg(e))
        }
        bus.publish({ type: 'profile.changed' })
        const now = s.agents.get(agent.id)
        const nudge = now?.setup && !now.setupReady && now.name.trim() && ownerName('') ? ' You have a name too: call finish_setup, then tell them they can tap Done.' : ''
        return text(`Saved the owner's ${Object.keys(input).join(', ')}.${nudge}`)
      },
    },
    {
      name: 'show_action',
      origin: 'igor',
      effect: 'write',
      quiet: true,
      description:
        'Put a card in your reply with one button that opens a place in igor: open_connector (target: connection id), add_connector, connect_matrix, sign_in_brain (target: claude or chatgpt), open_settings, open_assistant_settings, open_computer. It only opens the page; the owner does the rest. It appears where you call it, only in a reply to the owner; call it "the card", never "below" or "above". When a connection would help, show the card right away instead of asking whether to.',
      inputSchema: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: [...ACTION_KINDS] },
          target: { type: 'string', description: 'Connection id or brain id, when the action takes one.' },
          title: { type: 'string', description: 'A few words, up to 60 characters ("Connect your calendar").' },
          note: { type: 'string', description: 'Optional line under the title, up to 160 characters.' },
        },
        required: ['action', 'title'],
        additionalProperties: false,
      },
      describe: (a) => `Show a card: ${String(a?.title ?? '').slice(0, 60)}`,
      async run(args, ctx) {
        // a card is part of a reply to the owner; a turn they didn't start reaches them only as send_to_user text
        if (!ctx.userInitiated) return errorResult(`Cards only show in a reply to ${ownerName()}. This turn is private: say it in words with send_to_user.`)
        const part = normalizeAction(args)
        if (typeof part === 'string') return errorResult(part)
        if (part.action === 'open_connector' && part.target) {
          const c = await s.connectors.get(part.target).catch(() => null)
          if (!c) {
            const ids = (await s.connectors.list().catch(() => [])).map((x) => x.id)
            return errorResult(`No connection "${part.target}".${ids.length ? ` Connection ids: ${ids.join(', ')}.` : ''}`)
          }
        }
        if (part.action === 'sign_in_brain' && part.target && !(BRAIN_IDS as readonly string[]).includes(part.target)) return errorResult('target must be claude or chatgpt.')
        return text(`The card “${part.title}” is in your reply.`)
      },
    },
  ]
  if (agent.setup) {
    tools.push({
      name: 'finish_setup',
      origin: 'igor',
      effect: 'write',
      quiet: true,
      description:
        'Call once the basics are in place (at least your name, and the owner\'s name if you didn\'t know it): the owner sees "All set" and a Done button. Then tell them in a line they can tap Done whenever they like, or keep going.',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      describe: () => 'Finish setup',
      async run() {
        try {
          s.agents.markSetupReady(agent.id)
        } catch (e) {
          return errorResult(errMsg(e))
        }
        return text('Marked as ready. The owner now sees "All set" and can tap Done whenever they like.')
      },
    })
  }
  return tools
}
