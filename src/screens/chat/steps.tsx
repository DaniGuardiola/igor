import { useState } from 'react'
import type { MessagePart } from '@shared/types'
import { describeTool, parseArgs, summarizeSteps } from '@shared/tool-labels'
import type { StepPart } from '@client/blocks'
import { cn } from '@client/format'
import { useConnectors } from '@client/queries'
import { Expand, Icon, Press, Scroll, Spinner, Text, View, Working } from '@ui'
import { AlertCircle, Ban, Check, ChevronRight, Lightbulb, NotebookPen } from '@ui/icons'
import { ConnectorIcon, ToolIcon } from '../icons'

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

  const busy = current?.type === 'tool' ? describeTool(current) : thinkingNow ? { label: 'Thinking' } : writingNow ? { label: 'Writing a note' } : null

  return (
    <View>
      <Press onPress={() => setOpen((o) => !o)} expanded={open} className="group -mx-2 max-w-full flex-row items-center gap-2 self-start rounded-lg px-2 py-1 transition-colors hover:bg-accent/70">
        <View className="size-4 shrink-0 items-center justify-center">
          {busy ? (
            <Spinner className="size-3.5 text-brand-text" />
          ) : failed ? (
            <Icon of={AlertCircle} className="size-3.5 text-warning" strokeWidth={2} />
          ) : logo ? (
            <ConnectorIcon name={logo} className={cn('size-3.5', QUIET)} />
          ) : (
            <Icon of={note ? NotebookPen : toolCount === 0 ? Lightbulb : Check} className={cn('size-3.5', QUIET)} strokeWidth={toolCount === 0 ? 1.75 : 2} />
          )}
        </View>
        {busy ? (
          <View className="min-w-0 shrink flex-row items-baseline gap-1.5">
            <Working className="shrink-0 text-[13.5px] font-medium">{busy.label}</Working>
            {'detail' in busy && busy.detail ? <Text className="shrink truncate text-[13.5px] text-subtle-foreground">{busy.detail}</Text> : null}
          </View>
        ) : (
          <Text className={cn('shrink truncate text-[13.5px]', QUIET)}>{summarizeSteps(parts)}</Text>
        )}
        {toolCount > 1 && !current ? <Text className="shrink-0 text-[12px] text-subtle-foreground tabular-nums">{toolCount} steps</Text> : null}
        <View className={cn('shrink-0 opacity-50 transition-transform', open && 'rotate-90')}>
          <Icon of={ChevronRight} className={cn('size-3.5', QUIET)} strokeWidth={2} />
        </View>
      </Press>
      <Expand open={open}>
        <View role="list" className="mt-1 mb-2 ml-[7px] gap-0.5 border-l border-border pl-4">
          {parts.map((p, i) => (
            <View key={p.type === 'tool' ? p.toolCallId : `t${i}`} role="listitem">
              {p.type === 'tool' ? <ToolStep part={p} /> : <NoteStep text={p.text} note={p.type === 'text'} />}
            </View>
          ))}
        </View>
      </Expand>
    </View>
  )
}

/** text and icons of a line that can be pressed */
const QUIET = 'text-muted-foreground group-hover:text-foreground'
const ROW = 'group -mx-2 w-full flex-row items-center gap-2 rounded-md px-2 py-1'
const DETAIL = 'mt-1 mb-1.5 rounded-lg bg-muted/70 p-2.5'

function ToolStep({ part }: { part: Extract<MessagePart, { type: 'tool' }> }) {
  const [open, setOpen] = useState(false)
  const l = describeTool(part)
  const logo = useLogo(l.from)
  const args = Object.entries(parseArgs(part.args) ?? {})
  const hasDetail = args.length > 0 || !!part.result
  const quiet = hasDetail ? QUIET : 'text-muted-foreground'
  const mono = 'font-mono text-[12px] leading-relaxed break-words whitespace-pre-wrap'
  const keys = Math.max(...args.map(([k]) => k.length))
  return (
    <View>
      <Press disabled={!hasDetail} onPress={() => setOpen((o) => !o)} expanded={hasDetail ? open : undefined} className={cn(ROW, hasDetail && 'hover:bg-accent/70')}>
        {l.from ? <ConnectorIcon name={logo} className={cn('size-3.5 shrink-0', quiet)} /> : <ToolIcon kind={l.kind} className={cn('size-3.5 shrink-0', quiet)} />}
        {part.status === 'running' ? <Working className="shrink-0 text-[13px]">{l.label}</Working> : <Text className={cn('shrink-0 text-[13px]', quiet)}>{l.label}</Text>}
        {l.detail ? <Text className="min-w-0 shrink truncate text-[13px] text-subtle-foreground">{l.detail}</Text> : null}
        <View className="ml-auto shrink-0 flex-row items-center gap-1">
          {part.status === 'running' ? <Spinner className="size-3 text-brand-text" /> : null}
          {part.status === 'error' ? <Icon of={AlertCircle} className="size-3.5 text-warning" strokeWidth={2} /> : null}
          {part.status === 'denied' ? (
            <>
              <Icon of={Ban} className="size-3 text-subtle-foreground" strokeWidth={2} />
              <Text className="text-[12px] text-subtle-foreground">not allowed</Text>
            </>
          ) : null}
        </View>
      </Press>
      {open && hasDetail ? (
        <View className={cn(DETAIL, 'gap-2')}>
          {args.length > 0 ? (
            <View className="gap-0.5">
              {args.map(([k, v]) => (
                <View key={k} className="flex-row gap-3">
                  {/* a fixed-width font, so the values start in one line */}
                  <Text className={cn(mono, 'shrink-0 text-subtle-foreground')}>{k.padEnd(keys)}</Text>
                  <Text className={cn(mono, 'min-w-0 flex-1 text-foreground/80')}>{clipArg(typeof v === 'string' ? v : JSON.stringify(v, null, 1))}</Text>
                </View>
              ))}
            </View>
          ) : null}
          {part.result ? (
            <Scroll className="max-h-64 border-t border-border/70 pt-2">
              <Text className={cn(mono, 'text-muted-foreground')}>{part.result}</Text>
            </Scroll>
          ) : null}
        </View>
      ) : null}
    </View>
  )
}

/** Long arguments (a drawn SVG picture, a whole instructions file) stay readable in the step list. */
function clipArg(s: string, max = 600): string {
  return s.length > max ? `${s.slice(0, max)}… (${Math.round(s.length / 1000)}k characters)` : s
}

function NoteStep({ text, note }: { text: string; note: boolean }) {
  const [open, setOpen] = useState(false)
  return (
    <View>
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
