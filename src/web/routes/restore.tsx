// /restore: back to a backup, one thing at a time. Before there is any assistant (a new Mac), and from Settings.
import { useMutation, useQuery } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { useEffect, useState, type FormEvent } from 'react'
import type { FoundBackup } from '@shared/types'
import { ConnectList, ConnectRow } from '@web/components/setup/connect-list'
import { Fading } from '@web/components/setup/flow-view'
import { BigInput, Next, StepFrame, StepTitle } from '@web/components/setup/step-frame'
import { Button } from '@web/components/ui/button'
import { Input } from '@web/components/ui/input'
import { Skeleton } from '@web/components/ui/misc'
import { Spinner } from '@web/components/ui/spinner'
import { api, humanError } from '@web/lib/api'
import { useAgents } from '@web/lib/queries'
import { formatBytes } from '@web/lib/utils'

const day = (at: string) => new Date(at).toLocaleDateString([], { weekday: 'long', day: 'numeric', month: 'long' })
const time = (at: string) => new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })

export function RestorePage() {
  const navigate = useNavigate()
  const hasSome = !!useAgents().data?.length
  const [picked, setPicked] = useState<FoundBackup | null>(null)
  const restore = useMutation({
    // which igor this is, to know the next one by
    mutationFn: async ({ file, key }: { file: string; key?: string }) => ({ before: (await api.service()).pid, ...(await api.restoreBackup(file, key)) }),
    onError: () => {},
  })
  const back = () => {
    if (picked) {
      setPicked(null)
      restore.reset()
    } else void navigate({ to: hasSome ? '/settings/backups' : '/new', viewTransition: true })
  }
  const step = restore.data ? 'wait' : picked ? 'open' : 'pick'
  return (
    <StepFrame onBack={restore.isPending || restore.data ? undefined : back}>
      <Fading id={step}>
        {restore.data ? (
          <Wait {...restore.data} />
        ) : picked ? (
          <Open backup={picked} hasSome={hasSome} busy={restore.isPending} problem={restore.error && humanError(restore.error)} onRestore={(key) => restore.mutate({ file: picked.file, key })} />
        ) : (
          <Pick onPick={setPicked} />
        )}
      </Fading>
    </StepFrame>
  )
}

function Pick({ onPick }: { onPick: (b: FoundBackup) => void }) {
  const [where, setWhere] = useState('')
  const [typed, setTyped] = useState<string | null>(null)
  const found = useQuery({ queryKey: ['foundBackups', where], queryFn: () => api.foundBackups(where), retry: false, staleTime: 0 })
  // nothing in the usual places: where is it, then?
  const field = typed ?? (found.data?.length === 0 || where ? where : null)
  const submit = (e: FormEvent) => {
    e.preventDefault()
    setWhere(field?.trim() ?? '')
  }
  return (
    <>
      <StepTitle>Restore from a backup</StepTitle>
      <div className="mt-8">
        {found.isLoading ? (
          <Skeleton className="h-48 rounded-3xl" />
        ) : found.data?.length || field === null ? (
          <ConnectList>
            {found.data?.map((b) => (
              <ConnectRow key={b.file} icon="file-text" name={day(b.at)} line={`${time(b.at)} · ${b.place} · ${formatBytes(b.sizeBytes)}`} ready={false} onOpen={() => onPick(b)} />
            ))}
            {field === null ? <ConnectRow icon="folder" name="Another folder" ready={false} onOpen={() => setTyped('')} /> : null}
          </ConnectList>
        ) : null}
        {field === null || found.isLoading ? null : (
          <form onSubmit={submit} className="mt-3 flex gap-2">
            <Input
              autoFocus
              value={field}
              onChange={(e) => setTyped(e.target.value)}
              aria-label="Folder"
              placeholder="~/Backups"
              spellCheck={false}
              autoCapitalize="off"
              autoCorrect="off"
              maxLength={1000}
            />
            <Button type="submit" size="lg" variant="outline" disabled={!field.trim()}>
              Look
            </Button>
          </form>
        )}
        {found.isLoading || (!found.error && (!where || found.data?.length)) ? null : (
          <p role="alert" className="mt-3 text-center text-[14px] text-muted-foreground">
            {found.error ? humanError(found.error) : 'No backup there.'}
          </p>
        )}
      </div>
    </>
  )
}

function Open({ backup: b, hasSome, busy, problem, onRestore }: { backup: FoundBackup; hasSome: boolean; busy: boolean; problem: string | null; onRestore: (key?: string) => void }) {
  const [key, setKey] = useState('')
  const submit = (e: FormEvent) => {
    e.preventDefault()
    if (!busy) onRestore(b.needsKey ? key.trim() : undefined)
  }
  return (
    <form onSubmit={submit}>
      <StepTitle>{b.needsKey ? 'Recovery key' : `Back to ${day(b.at)}?`}</StepTitle>
      <p className="mt-3 text-center text-[15px] text-muted-foreground">
        {b.needsKey ? `${day(b.at)}, ${time(b.at)}` : time(b.at)} · {b.place}
      </p>
      {b.needsKey ? (
        <BigInput
          autoFocus
          value={key}
          onChange={(e) => setKey(e.target.value)}
          aria-label="Recovery key"
          aria-invalid={!!problem || undefined}
          disabled={busy}
          autoComplete="off"
          spellCheck={false}
          autoCapitalize="characters"
          className="mt-8 max-w-md font-mono text-[16px] sm:text-[17px]"
        />
      ) : null}
      {problem ? (
        <p role="alert" className="mt-4 text-center text-[14px] text-destructive">
          {problem}
        </p>
      ) : null}
      <Next>
        <Button type="submit" size="lg" className="min-w-40" loading={busy} disabled={b.needsKey && !key.trim()}>
          Restore
        </Button>
      </Next>
      {hasSome ? <p className="mt-6 text-center text-[13.5px] text-muted-foreground">What igor has now moves to ~/.igor/before-restore.</p> : null}
    </form>
  )
}

/** igor goes, and another one comes with the backup. */
function Wait({ restarts, before }: { restarts: boolean; before: number }) {
  useEffect(() => {
    const t = setInterval(() => {
      api.service().then(
        (s) => s.pid !== before && location.replace('/'),
        () => {},
      )
    }, 1_000)
    return () => clearInterval(t)
  }, [before])
  return (
    <>
      <StepTitle>{restarts ? 'Restoring…' : 'Now start igor again'}</StepTitle>
      {restarts ? null : <p className="mt-3 text-center text-[15px] text-muted-foreground">It stopped in its terminal.</p>}
      <Spinner className="mx-auto mt-10 size-6" />
    </>
  )
}
