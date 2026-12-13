// Settings → Matrix: the owner's own ID (whom the assistants write to), and the assistants' accounts, one each.
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { asMatrixId, MATRIX_ID } from '@shared/matrix-id'
import type { MatrixAccount, OwnerProfile } from '@shared/types'
import { api, humanError } from '@client/api'
import { keys, useAgents, useMatrixAccounts, useProfile, useSaveProfile } from '@client/queries'
import { useTyped } from '@client/typed'
import { Avatar, Button, Confirm, Icon, Input, LoadError, Row, SaveBar, Section, Skeleton, Text, View } from '@ui'
import { MessageSquare, Plus, Trash2 } from '@ui/icons'
import { LIST } from '../look'
import { MatrixFix, matrixTrouble } from '../matrix-fix'

/** `onConnect`: the steps for a new account, or to sign in again to the one given */
export function Matrix({ onConnect }: { onConnect: (again?: string) => void }) {
  const profile = useProfile().data
  return (
    <>
      <Accounts onConnect={onConnect} />
      {profile ? <YourId profile={profile} /> : null}
    </>
  )
}

function YourId({ profile }: { profile: OwnerProfile }) {
  const save = useSaveProfile()
  const id = useTyped(profile.matrixUserId ?? '')
  // "sam" is @sam:matrix.org
  const whole = asMatrixId(id.text)
  const isWrong = whole !== '' && !MATRIX_ID.test(whole)
  const submit = () => {
    if (id.dirty && !isWrong) save.mutate({ name: profile.name, matrixUserId: whole || null }, { onSuccess: id.drop })
  }
  return (
    <>
      <Section title="Your Matrix ID">
        <Input value={id.text} onChange={id.set} label="Your Matrix ID" placeholder="@you:beeper.com" kind="code" onSubmit={submit} />
        {id.dirty && whole && whole !== id.text.trim() ? (
          <Text className={isWrong ? 'mt-2 text-[13px] text-destructive' : 'mt-2 text-[13px] text-muted-foreground'}>{isWrong ? '@name:server.com' : whole}</Text>
        ) : null}
      </Section>
      <SaveBar show={id.dirty} saving={save.isPending} disabled={isWrong} onSave={submit} onDiscard={id.drop} />
    </>
  )
}

function Accounts({ onConnect }: { onConnect: (again?: string) => void }) {
  const accounts = useMatrixAccounts()
  const agents = useAgents().data
  const [removing, setRemoving] = useState<MatrixAccount | null>(null)
  if (!accounts.data)
    return accounts.error ? <LoadError text={humanError(accounts.error)} onRetry={() => void accounts.refetch()} loading={accounts.isFetching} /> : <Skeleton className="mt-4 h-40 rounded-2xl" />
  return (
    <Section
      title="Accounts"
      action={
        <Button variant="outline" size="sm" icon={Plus} onPress={() => onConnect()}>
          Add
        </Button>
      }
    >
      {accounts.data.length ? (
        <View className={LIST}>
          {accounts.data.map((a) => {
            const agent = agents?.find((x) => x.id === a.agentId)
            return (
              <Row
                key={a.id}
                title={agent?.name ?? 'Nobody’s yet'}
                detail={[a.userId, matrixTrouble(a)].filter(Boolean).join(' · ')}
                icon={
                  agent ? (
                    <Avatar name={agent.name} src={agent.avatar} size={32} />
                  ) : (
                    <View className="size-8 items-center justify-center rounded-full bg-muted">
                      <Icon of={MessageSquare} className="size-4 text-muted-foreground" />
                    </View>
                  )
                }
              >
                <MatrixFix id={a.id} state={a.state} onSignIn={() => onConnect(a.id)} />
                <Button variant="quiet" size="icon-sm" icon={Trash2} label={`Remove ${a.userId}`} onPress={() => setRemoving(a)} />
              </Row>
            )
          })}
        </View>
      ) : null}
      {removing ? <Remove account={removing} onClose={() => setRemoving(null)} /> : null}
    </Section>
  )
}

function Remove({ account, onClose }: { account: MatrixAccount; onClose: () => void }) {
  const qc = useQueryClient()
  const remove = useMutation({
    mutationFn: () => api.removeMatrixAccount(account.id),
    onSuccess: () => {
      qc.setQueryData(keys.matrixAccounts, (list: MatrixAccount[] | undefined) => list?.filter((a) => a.id !== account.id))
      for (const key of [keys.matrixAccounts, keys.agents, ['agent'], keys.setup]) void qc.invalidateQueries({ queryKey: key })
      onClose()
    },
  })
  return (
    <Confirm
      open
      onClose={onClose}
      title={`Remove ${account.userId}?`}
      text={account.inUseBy ? `${account.inUseBy} stops chatting on Matrix. Their conversation here stays.` : undefined}
      action="Remove"
      destructive
      loading={remove.isPending}
      onConfirm={() => remove.mutate()}
    />
  )
}
