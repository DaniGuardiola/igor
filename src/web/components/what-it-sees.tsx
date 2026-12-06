// "What <name> sees": the system prompt its last session opened with, the tools it was given and its
// memory index. Read-only; for when you want to know why it did something.
import { Check, ChevronDown, Copy, Eye } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import type { AgentSeenTool, ToolEffect } from '@shared/types'
import { Button } from '@web/components/ui/button'
import { Skeleton } from '@web/components/ui/misc'
import { Pill, type Tone } from '@web/components/ui/pill'
import { humanError } from '@web/lib/api'
import { useAgentSees, useBrains } from '@web/lib/queries'
import { cn, formatRelative } from '@web/lib/utils'

const EFFECT: Record<ToolEffect, { label: string; tone: Tone }> = {
  read: { label: 'reads', tone: 'neutral' },
  write: { label: 'changes things', tone: 'neutral' },
  external: { label: 'writes to people', tone: 'warning' },
  money: { label: 'spends money', tone: 'danger' },
  destructive: { label: 'deletes', tone: 'danger' },
}

export function WhatItSees({ agentId, name }: { agentId: string; name: string }) {
  const [open, setOpen] = useState(false)
  return (
    <section className="py-6">
      <button type="button" onClick={() => setOpen((o) => !o)} aria-expanded={open} className="group -mx-2 flex w-[calc(100%+1rem)] items-center gap-3 rounded-xl px-2 py-1 text-left outline-none focus-visible:ring-[3px] focus-visible:ring-ring">
        <div className="min-w-0 flex-1">
          <h2 className="flex items-center gap-2 text-[15px] font-semibold tracking-tight">
            <Eye className="size-4 text-muted-foreground" /> What {name} sees
          </h2>
          <p className="mt-0.5 text-[13.5px] text-muted-foreground">The instructions, tools and memory index it starts each session with.</p>
        </div>
        <ChevronDown className={cn('size-4 shrink-0 text-muted-foreground transition-transform group-focus-visible:text-foreground', open && 'rotate-180')} />
      </button>
      {open ? <Body agentId={agentId} name={name} /> : null}
    </section>
  )
}

function Body({ agentId, name }: { agentId: string; name: string }) {
  const sees = useAgentSees(agentId)
  const brains = useBrains()
  if (sees.isLoading) return <Skeleton className="mt-4 h-48 rounded-2xl" />
  if (sees.error) return <p className="mt-4 text-[13.5px] text-muted-foreground">{humanError(sees.error)}</p>
  const s = sees.data!
  const brain = brains.data?.find((b) => b.id === s.brain)
  const model = brain?.models.find((m) => m.id === s.model)?.name ?? s.model
  const groups = groupTools(s.tools)
  return (
    <div className="mt-4 space-y-5">
      <p className="text-[12.5px] text-muted-foreground">
        {s.openedAt ? `From the session it opened ${formatRelative(s.openedAt)}` : `${name} hasn't opened a session yet. Its prompt and tools show up here after the first one.`}
        {brain ? ` · ${brain.name}` : ''}
        {model ? ` · ${model}` : ''}
      </p>

      <Block title="System prompt" copy={s.systemPrompt ?? undefined}>
        {s.systemPrompt ? (
          <Mono>{s.systemPrompt}</Mono>
        ) : (
          <p className="px-4 py-3 text-[13.5px] text-muted-foreground">Shows up after its first session.</p>
        )}
      </Block>

      <Block title={s.tools.length ? `Tools · ${s.tools.length}` : 'Tools'} copy={s.tools.length ? s.tools.map((t) => t.name).join('\n') : undefined}>
        {!s.tools.length ? (
          <p className="px-4 py-3 text-[13.5px] text-muted-foreground">Shows up after its first session.</p>
        ) : null}
        <div className="max-h-96 divide-y overflow-y-auto scrollbar-thin">
          {groups.map((g) => (
            <div key={g.origin} className="px-4 py-2.5">
              <p className="mb-1.5 text-[11.5px] font-medium tracking-wide text-subtle-foreground uppercase">{g.label}</p>
              <ul className="space-y-1">
                {g.tools.map((t) => (
                  <li key={t.name} className="flex items-center gap-2 text-[13px]">
                    {/* the readable label first, the tool's id beside it (under it on a phone) */}
                    <span className="flex min-w-0 flex-col sm:flex-row sm:items-baseline sm:gap-2">
                      {t.label && t.label !== t.name ? <span className="truncate">{t.label}</span> : null}
                      <span className={cn('truncate font-mono', t.label && t.label !== t.name ? 'text-[11.5px] text-muted-foreground' : 'text-[12.5px]')} title={t.name}>
                        {t.name}
                      </span>
                    </span>
                    {t.effect && t.effect !== 'read' ? (
                      <Pill tone={EFFECT[t.effect].tone} className="ml-auto h-5 shrink-0 px-2 text-[11px]">
                        {EFFECT[t.effect].label}
                      </Pill>
                    ) : null}
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      </Block>

      <Block title="Memory index" copy={s.memoryIndex || undefined}>
        {s.memoryIndex ? <Mono>{s.memoryIndex}</Mono> : <p className="px-4 py-3 text-[13.5px] text-muted-foreground">No notes yet.</p>}
      </Block>
    </div>
  )
}

function groupTools(tools: AgentSeenTool[]) {
  const label = (o: string) => (o === 'native' ? 'Built in' : o === 'igor' ? 'igor' : o === 'computer' ? 'Computer' : o)
  const map = new Map<string, AgentSeenTool[]>()
  for (const t of tools) map.set(t.origin, [...(map.get(t.origin) ?? []), t])
  const order = (o: string) => (o === 'native' ? 0 : o === 'igor' ? 1 : o === 'computer' ? 2 : 3)
  return [...map.entries()].sort((a, b) => order(a[0]) - order(b[0]) || a[0].localeCompare(b[0])).map(([origin, list]) => ({ origin, label: label(origin), tools: list }))
}

function Block({ title, copy, children }: { title: string; copy?: string; children: ReactNode }) {
  const [copied, setCopied] = useState(false)
  return (
    <div className="overflow-hidden rounded-2xl border bg-card shadow-soft">
      <div className="flex h-10 items-center gap-2 border-b pr-1.5 pl-4">
        <p className="flex-1 text-[13px] font-medium">{title}</p>
        {copy ? (
          <Button
            variant="quiet"
            size="xs"
            onClick={() => {
              void navigator.clipboard?.writeText(copy).then(() => {
                setCopied(true)
                setTimeout(() => setCopied(false), 1500)
              })
            }}
          >
            {copied ? <Check /> : <Copy />} {copied ? 'Copied' : 'Copy'}
          </Button>
        ) : null}
      </div>
      {children}
    </div>
  )
}

function Mono({ children }: { children: string }) {
  return (
    <pre className="max-h-96 overflow-auto px-4 py-3 font-mono text-[12px] leading-relaxed whitespace-pre-wrap break-words text-foreground/90 scrollbar-thin">
      {children}
    </pre>
  )
}
