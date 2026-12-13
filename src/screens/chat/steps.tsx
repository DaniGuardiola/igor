import { useState, type ReactNode } from 'react'
import { describeTool, parseArgs, summarizeSteps } from '@shared/tool-labels'
import type { StepPart } from '@client/blocks'
import { cn } from '@client/format'
import { useConnectors } from '@client/queries'
import { inWords, stepOf, type ToolPart } from '@client/steps'
import { Expand, Icon, Link, Press, Scroll, Spinner, Text, View, Working } from '@ui'
import { AlertCircle, Check, ChevronRight, Lightbulb, NotebookPen } from '@ui/icons'
import { ConnectorIcon, ToolIcon } from '../icons'
import { useChatAgent } from './task-link'

/** the logo of a connector (ToolWords.from); none: it has none, or it isn't there any more */
const useLogo = (from: string | null | undefined) => useConnectors().data?.find((c) => c.id === from)?.icon ?? null

/** text and icons of a line that can be pressed */
const QUIET = 'text-muted-foreground group-hover:text-foreground'
/** to the left by its padding: the icon stands where everything starts */
const LINE = 'group relative -left-2 max-w-full flex-row items-center gap-2 self-start rounded-lg px-2 py-1'
const ROW = 'group relative -left-2 w-full flex-row items-center gap-2 rounded-md px-2 py-1'
const PRESSED = 'transition-colors hover:bg-accent/70'
const DETAIL = 'mt-1 mb-1.5 rounded-lg bg-muted/70 p-2.5'

const Chevron = ({ open }: { open?: boolean }) => (
  <View className={cn('shrink-0 opacity-50 transition-transform', open && 'rotate-90')}>
    <Icon of={ChevronRight} className={cn('size-3.5', QUIET)} strokeWidth={2} />
  </View>
)

/**
 * A run of tool calls and thinking, folded to one quiet line ("Checked mail · searched calendar"); a single one says
 * what it was about, and opens right away. While the turn is live, the line shows the step in progress instead.
 * `failed`: the whole turn did.
 */
export function StepsBlock({ parts, live, failed }: { parts: StepPart[]; live: boolean; failed: boolean }) {
  const [open, setOpen] = useState(false)
  const last = parts.at(-1)
  const current = live ? parts.findLast((p) => p.type === 'tool' && p.status === 'running') : undefined
  const tools = parts.filter((p) => p.type === 'tool')
  const only = parts.length === 1 ? tools[0] : undefined
  // the line starts with what it did first
  const logo = useLogo(tools[0]?.words?.from)

  const doing = current?.type === 'tool' ? describeTool(current) : live && last?.type === 'thinking' ? { label: 'Thinking' } : live && last?.type === 'text' ? { label: 'Writing a note' } : null
  // with a thought before it, it still says what it was about
  const about = tools.length === 1 ? stepOf(tools[0]).detail : null
  if (only && !doing && !failed) return <ToolStep part={only} alone />

  const icon = tools.length ? Check : parts.some((p) => p.type === 'text') ? NotebookPen : Lightbulb
  return (
    <View className="max-w-full">
      <Press onPress={() => setOpen((o) => !o)} expanded={open} className={cn(LINE, PRESSED)}>
        <View className="size-4 shrink-0 items-center justify-center">
          {doing ? (
            <Spinner className="size-3.5 text-brand-text" />
          ) : failed ? (
            <Icon of={AlertCircle} className="size-3.5 text-warning" strokeWidth={2} />
          ) : logo ? (
            <ConnectorIcon name={logo} className={cn('size-3.5', QUIET)} />
          ) : (
            <Icon of={icon} className={cn('size-3.5', QUIET)} strokeWidth={tools.length ? 2 : 1.75} />
          )}
        </View>
        {doing ? (
          <View className="min-w-0 shrink flex-row items-baseline gap-1.5">
            <Working className="shrink-0 text-[13.5px] font-medium">{doing.label}</Working>
            {'detail' in doing && doing.detail ? <Text className="shrink truncate text-[13.5px] text-subtle-foreground">{doing.detail}</Text> : null}
          </View>
        ) : (
          <>
            <Text className={cn('truncate text-[13.5px]', about ? 'shrink-0' : 'shrink', QUIET)}>{summarizeSteps(parts)}</Text>
            {about ? <Text className="min-w-0 shrink truncate text-[13.5px] text-subtle-foreground">{about}</Text> : null}
          </>
        )}
        {tools.length > 1 && !current ? <Text className="shrink-0 text-[12px] text-subtle-foreground tabular-nums">{tools.length} steps</Text> : null}
        <Chevron open={open} />
      </Press>
      <Expand open={open}>
        {only ? (
          <ToolDetail part={only} />
        ) : (
          <View role="list" className="mt-1 mb-2 ml-[7px] gap-0.5 border-l border-border pl-4">
            {parts.map((p, i) => (
              <View key={p.type === 'tool' ? p.toolCallId : `t${i}`} role="listitem">
                {p.type === 'tool' ? <ToolStep part={p} /> : <NoteStep text={p.text} note={p.type === 'text'} />}
              </View>
            ))}
          </View>
        )}
      </Expand>
    </View>
  )
}

/** One step: what it did and with what. `alone`: it stands in the chat by itself, not in a list. */
function ToolStep({ part, alone = false }: { part: ToolPart; alone?: boolean }) {
  const [open, setOpen] = useState(false)
  const agent = useChatAgent()
  const l = stepOf(part)
  const logo = useLogo(l.from)
  const opens = hasDetail(part)
  const quiet = opens || l.open ? QUIET : 'text-muted-foreground'
  const size = alone ? 'text-[13.5px]' : 'text-[13px]'
  const look = cn(alone ? LINE : ROW, (opens || l.open) && PRESSED)
  const icon =
    part.status === 'error' ? (
      <Icon of={AlertCircle} className="size-3.5 text-warning" strokeWidth={2} />
    ) : l.from ? (
      <ConnectorIcon name={logo} className={cn('size-3.5', quiet)} />
    ) : (
      <ToolIcon kind={l.kind} className={cn('size-3.5', quiet)} />
    )
  const line = (
    <>
      <View className={cn('shrink-0 items-center justify-center', alone && 'size-4')}>{icon}</View>
      {part.status === 'running' ? <Working className={cn('shrink-0', size)}>{l.label}</Working> : <Text className={cn('shrink-0', size, quiet)}>{l.label}</Text>}
      {l.detail ? <Text className={cn('min-w-0 shrink truncate text-subtle-foreground', size)}>{l.detail}</Text> : null}
      {part.status === 'running' ? <Spinner className="ml-auto size-3 shrink-0 text-brand-text" /> : null}
    </>
  )
  if (l.open)
    return (
      <Link href={`/a/${encodeURIComponent(agent.slug)}?${l.open}`} className={look}>
        {line}
        {alone ? <Chevron /> : null}
      </Link>
    )
  return (
    <View className="max-w-full">
      <Press disabled={!opens} onPress={() => setOpen((o) => !o)} expanded={opens ? open : undefined} className={look}>
        {line}
        {alone && opens ? <Chevron open={open} /> : null}
      </Press>
      <Expand open={open}>
        <ToolDetail part={part} />
      </Expand>
    </View>
  )
}

const hasDetail = (part: ToolPart) => {
  const { args, result } = part.words ? inWords(part) : { args: Object.keys(parseArgs(part.args) ?? {}), result: part.result }
  return args.length > 0 || !!result
}

/** What went in and what came out: a plugin's as text anybody can read, igor's own and commands as they are. */
function ToolDetail({ part }: { part: ToolPart }) {
  if (part.words) {
    const { args, result } = inWords(part)
    return (
      <Detail result={result} text="text-[13px] leading-relaxed break-words whitespace-pre-wrap">
        {args.map(([k, v]) =>
          v.length > 80 || v.includes('\n') ? (
            <Text key={k} className="py-1 text-[13px] leading-relaxed break-words whitespace-pre-wrap text-foreground/85">
              {clipArg(v, 4000)}
            </Text>
          ) : (
            <Text key={k} className="text-[13px] leading-relaxed break-words text-foreground/85">
              <Text className="text-subtle-foreground">{`${k}  `}</Text>
              {v}
            </Text>
          ),
        )}
      </Detail>
    )
  }
  const args = Object.entries(parseArgs(part.args) ?? {})
  const mono = 'font-mono text-[12px] leading-relaxed break-words whitespace-pre-wrap'
  const keys = Math.max(...args.map(([k]) => k.length))
  return (
    <Detail result={part.result ?? ''} text={mono}>
      {args.map(([k, v]) => (
        <View key={k} className="flex-row gap-3">
          {/* a fixed-width font, so the values start in one line */}
          <Text className={cn(mono, 'shrink-0 text-subtle-foreground')}>{k.padEnd(keys)}</Text>
          <Text className={cn(mono, 'min-w-0 flex-1 text-foreground/80')}>{clipArg(typeof v === 'string' ? v : JSON.stringify(v, null, 1))}</Text>
        </View>
      ))}
    </Detail>
  )
}

const Detail = ({ children, result, text }: { children: ReactNode[]; result: string; text: string }) => (
  <View className={cn(DETAIL, 'gap-2')}>
    {children.length ? <View className="gap-0.5">{children}</View> : null}
    {result ? (
      <Scroll className={cn('max-h-64', children.length > 0 && 'border-t border-border/70 pt-2')}>
        <Text className={cn(text, 'text-muted-foreground')}>{result}</Text>
      </Scroll>
    ) : null}
  </View>
)

/** Long arguments (a whole file) stay readable in the step list. */
function clipArg(s: string, max = 600): string {
  return s.length > max ? `${s.slice(0, max)}… (${Math.round(s.length / 1000)}k characters)` : s
}

function NoteStep({ text, note }: { text: string; note: boolean }) {
  const [open, setOpen] = useState(false)
  return (
    <View className="max-w-full">
      <Press onPress={() => setOpen((o) => !o)} expanded={open} className={cn(ROW, 'hover:bg-accent/70')}>
        <Icon of={note ? NotebookPen : Lightbulb} className={cn('size-3.5 shrink-0', QUIET)} />
        <Text className={cn('shrink-0 text-[13px]', QUIET)}>{note ? 'Note' : 'Thought'}</Text>
        {open ? null : <Text className="min-w-0 shrink truncate text-[13px] text-subtle-foreground">{text.replace(/\s+/g, ' ').slice(0, 120)}</Text>}
      </Press>
      {open ? (
        <View className={DETAIL}>
          <Text className="text-[13px] leading-relaxed whitespace-pre-wrap text-muted-foreground">{text}</Text>
        </View>
      ) : null}
    </View>
  )
}
