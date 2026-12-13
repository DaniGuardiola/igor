// One plugin: before it's connected what it is and what it can do, and then whose it is, who may use it and when it asks first.
import { useState } from 'react'
import { humanError } from '@client/api'
import { joinArgs } from '@client/shell-args'
import { host } from '@client/host'
import { isBroken, isYours, lineOf, updateSays, useCheck, useDisconnect, useGive, useTakeUpdate, useWho, whoseOf } from '@client/plugins'
import { useConnectorToggle } from '@client/queries'
import { IconTile } from '@screens/connect/parts'
import type { ConnectorDetail, CustomTransport } from '@shared/types'
import { Avatar, Button, Confirm, Glide, Link, Menu, Section, SwitchRow, Text, View } from '@ui'
import { CanDo, Tools } from './tools'

const BOX = 'overflow-hidden rounded-2xl border bg-card shadow-soft'

interface PageProps {
  c: ConnectorDetail
  /** `again`: with another account */
  onConnect: (again?: boolean) => void
  /** how one of their own runs */
  onEdit?: () => void
}

export function PluginView({ c, onConnect, onEdit }: PageProps) {
  const isMine = isYours(c)
  const maker = [c.by && `by ${c.by}`, c.unofficial && 'Unofficial'].filter(Boolean).join(' · ')
  return (
    <View className="gap-2 pb-10">
      <View className="flex-row items-center gap-4 pb-3">
        <Glide id={c.id}>
          <IconTile name={c.icon} />
        </Glide>
        <View className="min-w-0 flex-1">
          <Text heading className="text-[22px] leading-tight font-semibold tracking-tight break-words">
            {c.name}
          </Text>
          {maker ? <Text className="mt-0.5 text-[13.5px] text-muted-foreground">{maker}</Text> : null}
          {isMine && c.state !== 'disabled' && !isBroken(c) && !c.update ? (
            <Text className="mt-0.5 text-[14.5px] break-words text-muted-foreground">{c.state === 'starting' ? lineOf(c) : whoseOf(c)}</Text>
          ) : null}
        </View>
        {!isMine ? <Button onPress={() => onConnect()}>Connect</Button> : isStopped(c) || c.state === 'disabled' ? null : <More c={c} onConnect={onConnect} />}
      </View>
      {isMine ? <Connected c={c} onConnect={onConnect} onEdit={onEdit} /> : <Before c={c} />}
      <About c={c} />
    </View>
  )
}

const Before = ({ c }: { c: ConnectorDetail }) => (
  <View className="gap-6">
    <Text className="text-[15.5px] leading-relaxed text-pretty">{c.description}</Text>
    {c.tools.length ? <CanDo tools={c.tools} /> : null}
  </View>
)

/** igor doesn't run it any more: all there is left is to disconnect it */
const isStopped = (c: ConnectorDetail) => c.link?.fix?.kind === 'disconnect'

function Connected({ c, onConnect, onEdit }: PageProps) {
  if (isStopped(c)) return <Trouble c={c} onConnect={onConnect} />
  return (
    <>
      <Trouble c={c} onConnect={onConnect} />
      {c.update && !isBroken(c) ? <Update c={c} /> : null}
      {c.custom && c.transport && onEdit ? (
        <View className={`${BOX} min-h-13 flex-row items-center gap-3 py-2 pr-2.5 pl-4`}>
          <Text className="min-w-0 flex-1 truncate font-mono text-[12.5px] text-muted-foreground">{runs(c.transport)}</Text>
          <Button variant="outline" size="sm" onPress={onEdit}>
            Edit
          </Button>
        </View>
      ) : null}
      {c.state === 'disabled' ? null : <Who c={c} />}
      {c.tools.length ? <Tools c={c} /> : null}
    </>
  )
}

const runs = (t: CustomTransport) => (t.kind === 'url' ? t.url : t.kind === 'npm' ? joinArgs([t.package, ...t.args]) : joinArgs([t.command, ...t.args]))

const CARD = 'gap-3 rounded-2xl p-4'

/** What's wrong, and what puts it right */
function Trouble({ c, onConnect }: PageProps) {
  const { check, checking } = useCheck(c)
  const toggle = useConnectorToggle()
  const disconnect = useDisconnect(c.id)
  if (c.state === 'disabled')
    return (
      <View className={`${CARD} flex-row items-center border bg-card`}>
        <Text className="flex-1 text-[14.5px]">Off</Text>
        <Button size="sm" loading={toggle.isPending} onPress={() => toggle.mutate({ id: c.id, enabled: true })}>
          Turn on
        </Button>
      </View>
    )
  const fix = c.link?.fix
  if (!isBroken(c) && !fix) return null
  const press = () => {
    if (fix?.kind === 'connect') onConnect()
    else if (fix?.kind === 'disconnect') disconnect.mutate(undefined, { onError: (e) => host.error(humanError(e)) })
    else void check(fix?.kind === 'open')
  }
  return (
    <View role="status" className={`${CARD} bg-warning-soft`}>
      <Text className="text-[14.5px] leading-snug break-words text-warning-foreground">{c.stateDetail ?? 'Not working right now'}</Text>
      <View className="flex-row">
        <Button variant="outline" size="sm" loading={checking || disconnect.isPending} onPress={press}>
          {fix?.label ?? 'Try again'}
        </Button>
      </View>
    </View>
  )
}

/** A new version that can do more waits for a yes */
function Update({ c }: { c: ConnectorDetail }) {
  const take = useTakeUpdate(c)
  const [first, ...rest] = updateSays(c.name, c.update ?? [])
  return (
    <View className={`${CARD} border border-brand/20 bg-brand-soft`}>
      <View className="gap-1">
        <Text className="text-[14.5px] font-medium break-words">{first}</Text>
        {rest.map((line) => (
          <Text key={line} className="text-[13.5px] break-words text-muted-foreground">
            {line}
          </Text>
        ))}
      </View>
      <View className="flex-row">
        <Button size="sm" loading={take.isPending} onPress={() => take.mutate()}>
          Update
        </Button>
      </View>
    </View>
  )
}

function Who({ c }: { c: ConnectorDetail }) {
  const agents = useWho()
  const give = useGive(c.id)
  if (!agents?.length) return null
  return (
    <Section title="Who can use it">
      <View className={BOX}>
        {agents.map((a) => (
          <SwitchRow key={a.id} title={a.name} icon={<Avatar name={a.name} src={a.avatar} colorOf={a.folder} size={28} />} checked={a.connectors.includes(c.id)} onChange={(on) => give(a.id, on)} />
        ))}
      </View>
    </Section>
  )
}

function More({ c, onConnect }: PageProps) {
  const [leaving, setLeaving] = useState(false)
  const disconnect = useDisconnect(c.id)
  const toggle = useConnectorToggle()
  return (
    <>
      <Menu
        label="More"
        items={[
          !!c.link?.again && { label: c.link.again, onPress: () => onConnect(true) },
          c.custom ? { label: 'Turn off', onPress: () => toggle.mutate({ id: c.id, enabled: false }) } : { label: 'Disconnect', onPress: () => setLeaving(true), destructive: true },
        ]}
      />
      <Confirm
        open={leaving}
        onClose={() => setLeaving(false)}
        title={`Disconnect ${c.name}?`}
        text="Your assistants can’t use it any more."
        action="Disconnect"
        destructive
        loading={disconnect.isPending}
        onConfirm={() => disconnect.mutate(undefined, { onError: (e) => host.error(humanError(e)), onSettled: () => setLeaving(false) })}
      />
    </>
  )
}

/** The small print: through what, where its code goes, which version this is */
function About({ c }: { c: ConnectorDetail }) {
  const via = c.link?.via
  const lines = [via && via !== c.name && !c.custom ? `Through ${via}` : null, c.hosts.length ? `Talks to ${c.hosts.join(', ')}` : null].filter((l) => l !== null)
  if (!lines.length && !c.version) return null
  return (
    <View className="gap-1 px-1 pt-5">
      {lines.map((l) => (
        <Text key={l} className="text-[12.5px] leading-snug break-words text-subtle-foreground">
          {l}
        </Text>
      ))}
      {c.version ? (
        <View className="flex-row flex-wrap gap-x-3">
          <Text className="text-[12.5px] text-subtle-foreground">{c.version}</Text>
          {c.source ? (
            <Link href={c.source} className="rounded">
              <Text className="text-[12.5px] text-subtle-foreground underline underline-offset-2 hover:text-foreground">Source</Text>
            </Link>
          ) : null}
        </View>
      ) : null}
    </View>
  )
}
