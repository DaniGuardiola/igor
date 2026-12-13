import { AlertCircle, Ban, Check, ChevronRight, Lightbulb, NotebookPen } from 'lucide-react'
import { AnimatePresence, motion } from 'motion/react'
import { useState } from 'react'
import type { MessagePart } from '@shared/types'
import { describeTool, parseArgs, summarizeSteps } from '@shared/tool-labels'
import { cn } from '@web/lib/utils'
import { useConnectors } from '@web/lib/queries'
import { ConnectorIcon, ToolIcon } from '../icons'
import { Spinner } from '../ui/spinner'

/** steps: tool calls, thinking, and a private turn's own note */
export type StepPart = Extract<MessagePart, { type: 'tool' } | { type: 'thinking' }> | { type: 'text'; text: string; private: true }

/** the logo of a connector (ToolWords.from); none: it has none, or it isn't there any more */
const useLogo = (from: string | null | undefined) => useConnectors().data?.find((c) => c.id === from)?.icon ?? null

/**
 * A run of tool calls and thinking, folded to one quiet line ("Checked mail · searched calendar").
 * While the turn is live, the line shows the step in progress instead.
 */
export function StepsBlock({ parts, live }: { parts: StepPart[]; live: boolean }) {
  const [open, setOpen] = useState(false)
  const current = live ? [...parts].reverse().find((p) => p.type === 'tool' && p.status === 'running') : undefined
  const thinkingNow = live && !current && parts[parts.length - 1]?.type === 'thinking'
  const writingNow = live && !current && parts[parts.length - 1]?.type === 'text'
  const tools = parts.filter((p) => p.type === 'tool')
  const toolCount = tools.length
  // the line starts with what it did first
  const logo = useLogo(tools[0]?.words?.from)
  const note = toolCount === 0 && parts.some((p) => p.type === 'text')
  const failed = parts.some((p) => p.type === 'tool' && (p.status === 'error' || p.status === 'denied'))

  let title: React.ReactNode
  if (current && current.type === 'tool') {
    const l = describeTool(current)
    title = (
      <span className="flex min-w-0 items-baseline gap-1.5">
        <span className="shimmer-text shrink-0 font-medium">{l.label}</span>
        {l.detail ? <span className="truncate text-subtle-foreground">{l.detail}</span> : null}
      </span>
    )
  } else if (thinkingNow) {
    title = <span className="shimmer-text font-medium">Thinking</span>
  } else if (writingNow) {
    title = <span className="shimmer-text font-medium">Writing a note</span>
  } else {
    title = <span className="truncate">{summarizeSteps(parts)}</span>
  }

  return (
    <div className="my-1">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        className="group -mx-2 flex max-w-full items-center gap-2 rounded-lg px-2 py-1 text-left text-[13.5px] text-muted-foreground transition-colors hover:bg-accent/70 hover:text-foreground"
      >
        <span className="flex size-4 shrink-0 items-center justify-center">
          {current || thinkingNow || writingNow ? (
            <Spinner className="size-3.5 text-brand" />
          ) : failed ? (
            <AlertCircle className="size-3.5 text-warning" strokeWidth={2} />
          ) : note ? (
            <NotebookPen className="size-3.5" strokeWidth={1.75} />
          ) : toolCount === 0 ? (
            <Lightbulb className="size-3.5" strokeWidth={1.75} />
          ) : logo ? (
            <ConnectorIcon name={logo} className="size-3.5" />
          ) : (
            <Check className="size-3.5" strokeWidth={2} />
          )}
        </span>
        {title}
        {toolCount > 1 && !current ? <span className="shrink-0 text-[12px] text-subtle-foreground tabular-nums">{toolCount} steps</span> : null}
        <ChevronRight className={cn('size-3.5 shrink-0 opacity-50 transition-transform', open && 'rotate-90')} strokeWidth={2} />
      </button>
      <AnimatePresence initial={false}>
        {open ? (
          <motion.div
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: 'auto', opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ duration: 0.2, ease: [0.32, 0.72, 0, 1] }}
            className="overflow-hidden"
          >
            <ol className="mt-1 mb-2 ml-[7px] space-y-0.5 border-l pl-4">
              {parts.map((p, i) => (
                <li key={p.type === 'tool' ? p.toolCallId : `t${i}`}>
                  {p.type === 'tool' ? <ToolStep part={p} /> : p.type === 'text' ? <ThinkingStep text={p.text} label="Note" icon={NotebookPen} /> : <ThinkingStep text={p.text} />}
                </li>
              ))}
            </ol>
          </motion.div>
        ) : null}
      </AnimatePresence>
    </div>
  )
}

function ToolStep({ part }: { part: Extract<MessagePart, { type: 'tool' }> }) {
  const [open, setOpen] = useState(false)
  const l = describeTool(part)
  const logo = useLogo(l.from)
  const args = parseArgs(part.args)
  const hasDetail = (args && Object.keys(args).length > 0) || !!part.result
  return (
    <div>
      <button
        type="button"
        disabled={!hasDetail}
        onClick={() => setOpen((o) => !o)}
        aria-expanded={hasDetail ? open : undefined}
        className="-mx-2 flex w-full min-w-0 items-center gap-2 rounded-md px-2 py-1 text-left text-[13px] text-muted-foreground enabled:hover:bg-accent/70 enabled:hover:text-foreground"
      >
        {l.from ? <ConnectorIcon name={logo} className="size-3.5 shrink-0" /> : <ToolIcon kind={l.kind} className="size-3.5 shrink-0" />}
        <span className={cn('shrink-0', part.status === 'running' && 'shimmer-text')}>{l.label}</span>
        {l.detail ? <span className="min-w-0 truncate text-subtle-foreground">{l.detail}</span> : null}
        <span className="ml-auto flex shrink-0 items-center">
          {part.status === 'running' ? <Spinner className="size-3 text-brand" /> : null}
          {part.status === 'error' ? <AlertCircle className="size-3.5 text-warning" strokeWidth={2} /> : null}
          {part.status === 'denied' ? (
            <span className="flex items-center gap-1 text-[12px] text-subtle-foreground">
              <Ban className="size-3" /> not allowed
            </span>
          ) : null}
        </span>
      </button>
      {open && hasDetail ? (
        <div className="mt-1 mb-2 space-y-2 rounded-lg bg-muted/70 p-2.5 font-mono text-[12px] leading-relaxed text-muted-foreground">
          {args && Object.keys(args).length > 0 ? (
            <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5">
              {Object.entries(args).map(([k, v]) => (
                <div key={k} className="contents">
                  <dt className="text-subtle-foreground">{k}</dt>
                  <dd className="min-w-0 break-words whitespace-pre-wrap text-foreground/80">{clipArg(typeof v === 'string' ? v : JSON.stringify(v, null, 1))}</dd>
                </div>
              ))}
            </dl>
          ) : null}
          {part.result ? <pre className="max-h-64 overflow-auto border-t border-border/70 pt-2 break-words whitespace-pre-wrap scrollbar-thin">{part.result}</pre> : null}
        </div>
      ) : null}
    </div>
  )
}

/** Long arguments (a drawn SVG picture, a whole instructions file) stay readable in the step list. */
function clipArg(s: string, max = 600): string {
  return s.length > max ? `${s.slice(0, max)}… (${Math.round(s.length / 1000)}k characters)` : s
}

function ThinkingStep({ text, label = 'Thought', icon: Icon = Lightbulb }: { text: string; label?: string; icon?: typeof Lightbulb }) {
  const [open, setOpen] = useState(false)
  return (
    <div>
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        className="-mx-2 flex w-full items-center gap-2 rounded-md px-2 py-1 text-left text-[13px] text-muted-foreground hover:bg-accent/70 hover:text-foreground"
      >
        <Icon className="size-3.5 shrink-0" strokeWidth={1.75} />
        <span className="shrink-0">{label}</span>
        {!open ? <span className="min-w-0 truncate text-subtle-foreground">{text.replace(/\s+/g, ' ').slice(0, 120)}</span> : null}
      </button>
      {open ? <p className="mt-1 mb-2 rounded-lg bg-muted/70 p-2.5 text-[13px] leading-relaxed whitespace-pre-wrap text-muted-foreground">{text}</p> : null}
    </div>
  )
}
