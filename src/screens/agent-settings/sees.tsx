// What an assistant's last session opened with: the system prompt, the tools, the index of their notes. For when you want to
// know why they did something.
import type { AgentDetail } from '@shared/api'
import type { AgentSeenTool, ToolEffect } from '@shared/types'
import { humanError } from '@client/api'
import { formatRelative } from '@client/format'
import { useAgentSees, useBrains } from '@client/queries'
import { Button, LoadError, Section, Skeleton, Text, View } from '@ui'
import { Check, Copy } from '@ui/icons'
import { useCopy } from '../use-copy'

const EFFECT: Partial<Record<ToolEffect, string>> = { external: 'Writes to people', money: 'Spends', destructive: 'Deletes' }

const QUIET = 'text-[13.5px] text-muted-foreground'

export function Sees({ detail: { agent } }: { detail: AgentDetail }) {
  const sees = useAgentSees(agent.id)
  const brains = useBrains().data
  const s = sees.data
  if (!s) return sees.error ? <LoadError text={humanError(sees.error)} onRetry={() => void sees.refetch()} loading={sees.isFetching} /> : <Skeleton className="mt-4 h-96 rounded-2xl" />
  const brain = brains?.find((b) => b.id === s.brain)
  const model = brain?.models.find((m) => m.id === s.model)?.name ?? s.model
  return (
    <>
      <Text className={`pt-4 pb-2 ${QUIET}`}>{s.openedAt ? [formatRelative(s.openedAt), brain?.name, model].filter(Boolean).join(' · ') : 'Nothing yet'}</Text>
      {s.openedAt ? (
        <>
          <Part title="System prompt" text={s.systemPrompt ?? ''} />
          <Section title="Tools">
            <View className="gap-4">
              {byOrigin(s.tools).map(([origin, tools]) => (
                <View key={origin} className="gap-1.5">
                  <Text className="text-[12.5px] font-medium text-subtle-foreground">{origin}</Text>
                  {tools.map((t) => (
                    <View key={t.name} className="flex-row items-baseline gap-3">
                      <Text className="min-w-0 flex-1 text-[14px] break-words">
                        {t.label || t.name}
                        {t.label && t.label !== t.name ? <Text className="font-mono text-[12px] text-subtle-foreground">{`  ${t.name}`}</Text> : null}
                      </Text>
                      {t.effect && EFFECT[t.effect] ? <Text className="shrink-0 text-[12.5px] text-warning-foreground">{EFFECT[t.effect]}</Text> : null}
                    </View>
                  ))}
                </View>
              ))}
            </View>
          </Section>
        </>
      ) : null}
      <Part title="Memory index" text={s.memoryIndex} />
    </>
  )
}

function Part({ title, text }: { title: string; text: string }) {
  const [copied, copy] = useCopy(text)
  return (
    <Section
      title={title}
      action={
        text ? (
          <Button variant="quiet" size="xs" icon={copied ? Check : Copy} onPress={copy}>
            {copied ? 'Copied' : 'Copy'}
          </Button>
        ) : null
      }
    >
      {text ? <Text className="font-mono text-[12.5px] leading-relaxed break-words whitespace-pre-wrap">{text}</Text> : <Text className={QUIET}>Nothing yet</Text>}
    </Section>
  )
}

const NAMES: Record<string, string> = { native: 'Built in', computer: 'Computer' }
const FIRST = ['native', 'igor', 'computer']

/** Built in, igor's, the computer's, and then each connector's. */
function byOrigin(tools: AgentSeenTool[]): [string, AgentSeenTool[]][] {
  const origins = [...new Set(tools.map((t) => t.origin))]
  const rank = (o: string) => (FIRST.includes(o) ? FIRST.indexOf(o) : FIRST.length)
  return origins.sort((a, b) => rank(a) - rank(b) || a.localeCompare(b)).map((o) => [NAMES[o] ?? o, tools.filter((t) => t.origin === o)])
}
