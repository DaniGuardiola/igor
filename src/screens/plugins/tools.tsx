// What a plugin can do, by what happens then. Connected, each kind has one answer to when it asks first, and any of them its own.
import { useState, type ReactNode } from 'react'
import { isRisky, policyOf, toolGroups, useToolPolicy, type ToolGroup } from '@client/plugins'
import { cn } from '@client/format'
import type { ConnectorDetail, ConnectorTool, ToolPolicy } from '@shared/types'
import { ChooseRow, Expand, Icon, Press, Text, View } from '@ui'
import { ChevronRight } from '@ui/icons'

const BOX = 'overflow-hidden rounded-2xl border bg-card shadow-soft'

const POLICIES: { value: ToolPolicy; label: string }[] = [
  { value: 'default', label: 'As each assistant' },
  { value: 'ask', label: 'Ask' },
  { value: 'allow', label: 'Never ask' },
  { value: 'off', label: 'Off' },
]

/** before it's connected: only to look at */
export const CanDo = ({ tools }: { tools: ConnectorTool[] }) => (
  <View className={BOX}>
    {toolGroups(tools).map((g) => (
      <Folded key={g.id} title={g.title}>
        <View className="gap-2.5 px-4 pt-1 pb-4">
          {g.tools.map((t) => (
            <Text key={t.name} className="text-[13.5px] text-muted-foreground">
              {t.label}
            </Text>
          ))}
        </View>
      </Folded>
    ))}
  </View>
)

export function Tools({ c }: { c: ConnectorDetail }) {
  const { tools, choose } = useToolPolicy(c.id, c.tools)
  return (
    <View className="gap-4">
      {toolGroups(tools).map((g) => (
        <View key={g.id} className={BOX}>
          {g.id === 'read' ? <Reads group={g} onSet={choose} /> : <Group group={g} onSet={choose} />}
        </View>
      ))}
    </View>
  )
}

type Set = ReturnType<typeof useToolPolicy>['choose']

/** Looking never asks by itself, so it's folded away, unless something in it was set. */
const Reads = ({ group: { title, tools }, onSet }: { group: ToolGroup; onSet: Set }) => (
  <Folded title={title} isOpen={tools.some((t) => t.policy !== 'default')}>
    {tools.map((t) => (
      <Tool key={t.name} tool={t} same="default" onSet={onSet} />
    ))}
  </Folded>
)

function Group({ group: { title, tools }, onSet }: { group: ToolGroup; onSet: Set }) {
  const policy = policyOf(tools)
  const isSafe = !tools.some(isRisky)
  return (
    <>
      <ChooseRow
        title={title}
        value={policy}
        // not for deleting and paying in one go
        options={POLICIES.filter((p) => p.value !== 'allow' || isSafe || policy === 'allow')}
        warn={policy === 'allow' && !isSafe}
        onChange={(p) => onSet({ tools: tools.map((t) => t.name), policy: p })}
      />
      {tools.map((t) => (
        <Tool key={t.name} tool={t} same={policy} onSet={onSet} />
      ))}
    </>
  )
}

/** `same`: what its kind is set to; it only says when it's another */
const Tool = ({ tool: t, same, onSet }: { tool: ConnectorTool; same: ToolPolicy; onSet: Set }) => (
  <ChooseRow
    small
    title={t.label}
    about={t.description}
    value={t.policy}
    isQuiet={t.policy === same}
    options={POLICIES}
    warn={t.policy === 'allow' && isRisky(t)}
    onChange={(policy) => onSet({ tools: [t.name], policy })}
  />
)

/** A kind, and what's in it when it's opened */
function Folded({ title, isOpen = false, children }: { title: string; isOpen?: boolean; children: ReactNode }) {
  const [open, setOpen] = useState(isOpen)
  return (
    <View className="-mt-px border-t">
      <Press expanded={open} onPress={() => setOpen(!open)} className="min-h-13 flex-row items-center gap-3 px-4 py-2.5 hover:bg-accent/50">
        <Text className="flex-1 text-[14px] font-medium">{title}</Text>
        <Icon of={ChevronRight} className={cn('size-4 text-subtle-foreground transition-transform', open && 'rotate-90')} />
      </Press>
      <Expand open={open}>{children}</Expand>
    </View>
  )
}
