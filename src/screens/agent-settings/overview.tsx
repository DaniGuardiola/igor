// An assistant's settings: who they are, changed right there, and a row for everything else with how it is now.
import { modelLabel } from '@shared/models'
import { RINGTONES, ringtoneOf } from '@shared/ring'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useState, type ReactNode } from 'react'
import { AGENT_NAME_MAX, type AgentDetail } from '@shared/api'
import type { ApprovalMode } from '@shared/types'
import { api } from '@client/api'
import { keys, useBrains, useConnectors, useMemory, useVoice } from '@client/queries'
import { useSaveAgent } from '@client/save-agent'
import { useTyped } from '@client/typed'
import { BrainLogo, Button, Confirm, Input, Row, SaveBar, Text, TextArea, View } from '@ui'
import { Bell, Eye, FileText, MessageSquare, NotebookPen, Plug, ShieldQuestion, Sparkles, Trash2 } from '@ui/icons'
import { ConnectorIcon } from '../icons'
import { LIST } from '../look'
import { matrixTrouble } from '../matrix-fix'
import { RowIcon } from '../row-icon'
import { PictureButton } from './picture'

export const ASKS: Record<ApprovalMode, string> = { smart: 'When it matters', always: 'Always', never: 'Never' }

const VALUE = 'text-[13.5px] text-muted-foreground'
const FOR_MAX = 300

/** `onGone`: they're deleted */
export function AgentOverview({ detail, onGone }: { detail: AgentDetail; onGone: () => void }) {
  const { agent, instructions, matrix } = detail
  const base = `/a/${encodeURIComponent(agent.slug)}/settings`
  const brain = useBrains().data?.find((b) => b.id === agent.brain)
  const connectors = useConnectors().data?.filter((c) => agent.connectors.includes(c.id))
  const notes = useMemory(agent.id).data?.length
  const voice = useVoice().data
  const trouble = matrix && matrixTrouble(matrix)
  return (
    <Who detail={detail}>
      <View className={LIST}>
        <Row href={`${base}/instructions`} icon={<RowIcon of={FileText} />} title="Instructions">
          {firstLine(instructions)}
        </Row>
        <Row href={`${base}/provider`} icon={<RowIcon of={Sparkles} />} title="Provider">
          <View className="min-w-0 shrink flex-row items-center gap-2">
            <BrainLogo id={agent.brain} className="size-4 shrink-0" />
            <Text className={`min-w-0 shrink truncate ${VALUE}`}>{modelLabel(brain?.models, agent.model)}</Text>
          </View>
        </Row>
        <Row href={`${base}/asks`} icon={<RowIcon of={ShieldQuestion} />} title="Asks first">
          {ASKS[agent.approvals]}
        </Row>
        <Row href={`${base}/plugins`} icon={<RowIcon of={Plug} />} title="Plugins">
          {connectors?.length ? (
            <View className="flex-row items-center gap-2">
              {connectors.slice(0, 5).map((c) => (
                <ConnectorIcon key={c.id} name={c.icon} className="size-4 shrink-0 text-muted-foreground" />
              ))}
              {connectors.length > 5 ? <Text className={VALUE}>{`+${connectors.length - 5}`}</Text> : null}
            </View>
          ) : connectors ? (
            'None'
          ) : null}
        </Row>
        <Row href={`${base}/matrix`} icon={<RowIcon of={MessageSquare} />} title="Matrix">
          {!matrix ? 'Off' : trouble ? <Text className="min-w-0 shrink truncate text-[13.5px] text-warning-foreground">{trouble}</Text> : matrix.botUserId}
        </Row>
        {voice?.state === 'ready' ? (
          <Row href={`${base}/ringtone`} icon={<RowIcon of={Bell} />} title="Ringtone">
            {RINGTONES.find((r) => r.id === ringtoneOf(agent.ringtone ?? voice.ringtone))!.name}
          </Row>
        ) : null}
        <Row href={`${base}/memory`} icon={<RowIcon of={NotebookPen} />} title="Memory">
          {notes === undefined ? null : `${notes} note${notes === 1 ? '' : 's'}`}
        </Row>
        <Row href={`${base}/sees`} icon={<RowIcon of={Eye} />} title={`What ${agent.name} sees`} />
      </View>
      <Delete id={agent.id} name={agent.name} onGone={onGone} />
    </Who>
  )
}

const firstLine = (text: string) =>
  text
    .split('\n')
    .map((l) => l.replace(/^[\s#>*-]+/, '').trim())
    .find(Boolean) ?? 'None'

/** Their picture, name and what for, over the rest of the page. */
function Who({ detail: { agent }, children }: { detail: AgentDetail; children: ReactNode }) {
  const save = useSaveAgent(agent.id)
  const name = useTyped(agent.name)
  const job = useTyped(agent.description)
  const submit = () => {
    if (!(name.dirty || job.dirty) || !name.text.trim()) return
    save.mutate(
      { ...(name.dirty && { name: name.text.trim() }), ...(job.dirty && { description: job.text.trim() }) },
      {
        onSuccess: () => {
          name.saved(name.text)
          job.saved(job.text)
        },
      },
    )
  }
  return (
    <>
      <View className="flex-row items-start gap-4 py-4">
        <PictureButton agent={agent} />
        <View className="min-w-0 flex-1 gap-2">
          <Input value={name.text} onChange={(v) => name.set(v.slice(0, AGENT_NAME_MAX))} label="Name" onSubmit={submit} className="font-medium" />
          <TextArea value={job.text} onChange={(v) => job.set(v.replaceAll('\n', ' ').slice(0, FOR_MAX))} label="What they’re for" placeholder="What for?" className="min-h-11 py-2 leading-normal" />
        </View>
      </View>
      {children}
      <SaveBar
        show={name.dirty || job.dirty}
        saving={save.isPending}
        disabled={!name.text.trim()}
        onSave={submit}
        onDiscard={() => {
          name.drop()
          job.drop()
        }}
      />
    </>
  )
}

function Delete({ id, name, onGone }: { id: string; name: string; onGone: () => void }) {
  const qc = useQueryClient()
  const [asked, setAsked] = useState(false)
  const remove = useMutation({
    mutationFn: () => api.deleteAgent(id),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: keys.agents })
      onGone()
    },
  })
  return (
    <View className="items-center pt-6">
      <Button variant="destructive-ghost" size="sm" icon={Trash2} onPress={() => setAsked(true)}>
        {`Delete ${name}`}
      </Button>
      <Confirm
        open={asked}
        onClose={() => setAsked(false)}
        title={`Delete ${name}?`}
        text="Their conversation, plans and own notes go, too. It can’t be undone."
        action="Delete"
        destructive
        loading={remove.isPending}
        onConfirm={() => remove.mutate()}
      />
    </View>
  )
}
