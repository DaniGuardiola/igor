// The agents' computer tool: asking the owner to take over. Everything else the agent does on the
// computer it does natively there (its harness runs inside: shell, files, `browser`, screenshots with
// `import` + reading the image), and send_file takes paths on the computer.
import type { Agent, Takeover } from '@shared/types'
import { settings } from '../config'
import { logger } from '../log'
import type { Services } from '../services'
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
      `Ask ${owner} to take over the computer for something only they can do: a captcha, a login or 2FA code, a payment confirmation, a cookie wall that blocks you. ` +
      'They get a link in your conversation that opens the live desktop. Returns at once: then do other work or end your turn; you get a message here when they are done. ' +
      'Leave the page ready (the right tab in front) before asking, and say exactly what they should do. Until they are done, `browser` refuses: leave the browser, mouse and keyboard alone.',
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
      if (!created)
        return text(`You already asked ${owner} to take over (${takeover.reason}); the link is ${link}. Wait for their answer: you'll get a message here when they're done.`)
      try {
        s.conversation.deliver(ctx.mainThreadId, {
          role: 'assistant',
          parts: [{ type: 'text', text: `I need you on the computer: ${takeover.reason}\n${link}` }],
          source: 'agent',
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

  return [requestHuman]
}
