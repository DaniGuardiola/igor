// The agents' computer tools: asking the owner to take over, and for their OK to something in the browser. Everything else the agent does on the
// computer it does natively there (its harness runs inside: shell, files, `browser`, screenshots with
// `import` + reading the image), and send_to_user takes file paths on the computer.
import type { Agent, Takeover } from '@shared/types'
import { settings } from '../config'
import { logger } from '../log'
import type { Services } from '../services'
import { detailOf, truncate } from '../tools/policy'
import { notApproved } from '../tools/approvals'
import { errorResult, text, type ToolDef } from '../tools/types'
import { ownerName } from '../owner'

const log = logger('computer-tools')

export interface ComputerToolDeps {
  requestTakeover(opts: { agentId: string; threadId: string; mainThreadId: string; reason: string }): { takeover: Takeover; created: boolean }
}

/**
 * agent-browser session (the `browser` wrapper's $AGENT_BROWSER_SESSION): one per agent for its main
 * thread, one per background task thread, so each keeps its own tabs.
 */
export function browserSession(agent: Pick<Agent, 'slug' | 'mainThreadId'>, threadId: string): string {
  const base = agent.slug.replace(/[^A-Za-z0-9_-]/g, '') || 'agent'
  if (threadId === agent.mainThreadId) return base
  return `${base}-${threadId.replace(/[^A-Za-z0-9]/g, '').slice(0, 8)}`
}

export function computerTools(s: Services, _agent: Agent, deps: ComputerToolDeps): ToolDef[] {
  // built per session, so the owner's current name is used
  const owner = ownerName()

  const requestHuman: ToolDef = {
    name: 'computer_request_human',
    origin: 'computer',
    description:
      `Ask ${owner} to take over the computer for what only they can do: a captcha, a login or 2FA code, a payment confirmation, a cookie wall that blocks you. ` +
      "Put the right tab in front first and say exactly what they should do. Returns at once: do other work or end your turn; you get a message here when they're done. " +
      'Until then `browser` refuses; leave the mouse and keyboard alone too.',
    inputSchema: {
      type: 'object',
      properties: { reason: { type: 'string', description: `what ${owner} should do, short and concrete, e.g. "Solve the captcha on example.com, then press Done"` } },
      required: ['reason'],
    },
    effect: 'read',
    describe: (a) => `Ask you to take over the computer: ${String(a?.reason ?? '')}`,
    async run(args, ctx) {
      const reason = String(args?.reason ?? '').trim()
      if (!reason) return errorResult(`Say what ${owner} should do (reason).`)
      const { takeover, created } = deps.requestTakeover({
        agentId: ctx.agentId,
        threadId: ctx.threadId,
        mainThreadId: ctx.mainThreadId,
        reason,
      })
      const link = `${settings().publicUrl.replace(/\/$/, '')}${takeover.url}`
      if (!created) return text(`You already asked ${owner} to take over (${takeover.reason}); the link is ${link}. Wait for their answer: you'll get a message here when they're done.`)
      try {
        s.conversation.deliver(ctx.mainThreadId, {
          role: 'assistant',
          parts: [{ type: 'action', action: 'take_over', target: takeover.url.split('/').pop(), title: 'I need you on the computer', note: takeover.reason }],
          source: ctx.trigger,
          runId: ctx.runId,
          push: true,
        })
      } catch (e) {
        log.error('could not deliver the takeover link', e)
      }
      return text(
        `Asked ${owner} to take over the computer (they got the link in your conversation). Don't use the browser, mouse or keyboard until they're done ` +
          `(\`browser\` refuses meanwhile); you'll get a message in this conversation when they finish. Meanwhile do other work, or end your turn.`,
      )
    },
  }

  const askOk: ToolDef = {
    name: 'computer_ask_ok',
    origin: 'computer',
    description:
      `Ask ${owner} for their yes to one thing you're about to do in the browser that pays, commits them to something or sends something as them, unless they've just asked for exactly that. ` +
      'They get a card with what you give here, and you get their answer. A yes is for that one thing as you described it, once.',
    inputSchema: {
      type: 'object',
      properties: {
        what: { type: 'string', description: 'the one thing, short: "Buy 2 seats on the 9:40 to Porto"' },
        site: { type: 'string', description: 'where, e.g. "trains.example.com"' },
        cost: { type: 'string', description: 'the total with its currency, when it costs something' },
        details: { type: 'string', description: 'what else they should know before they say yes: the terms, the text you send' },
      },
      required: ['what', 'site'],
    },
    // the card is its own
    effect: 'read',
    describe: (a) => `Ask for your OK: ${String(a?.what ?? '')}`,
    async run({ what, ...rest }, ctx) {
      // they say yes to what the card shows of it
      const title = truncate(String(what ?? '').trim(), 200)
      if (!title) return errorResult('Say what you want to do (what).')
      if (s.agents.get(ctx.agentId)?.approvals === 'never') return text(`${owner} doesn't want to be asked: go on with this, if it's what they would want: ${title}.`)
      const goOn = ctx.pauseDeadline?.()
      const answer = await s.approvals.request(ctx, { toolName: askOk.name, title, detail: detailOf(rest), effect: rest.cost ? 'money' : 'external' })
      goOn?.()
      return answer === 'approved' ? text(`${owner} said yes to this: ${title}. Nothing else.`) : notApproved(answer, ctx)
    },
  }

  return [requestHuman, askOk]
}
