// /settings/backups: where they go, how the last one went, and back to one.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { ArrowLeft } from 'lucide-react'
import { useState, type FormEvent } from 'react'
import type { BackupStatus } from '@shared/types'
import { PageHeader } from '@web/components/shell/app-shell'
import { ConnectList, ConnectRow } from '@web/components/setup/connect-list'
import { Fading } from '@web/components/setup/flow-view'
import { Next, StepTitle } from '@web/components/setup/step-frame'
import { Button, buttonVariants } from '@web/components/ui/button'
import { CopyButton } from '@web/components/ui/copy-button'
import { Confirm } from '@web/components/ui/dialog'
import { Input } from '@web/components/ui/input'
import { Skeleton } from '@web/components/ui/misc'
import { Tooltip } from '@web/components/ui/tooltip'
import { api, humanError } from '@web/lib/api'
import { keys, useBackups } from '@web/lib/queries'
import { useUnsaved } from '@web/lib/unsaved'
import { formatBytes, formatRelative } from '@web/lib/utils'

export function BackupsPage() {
  const qc = useQueryClient()
  const { data: status, error } = useBackups()
  const [moving, setMoving] = useState(false)
  // shown once: igor doesn't give it again
  const [key, setKey] = useState<string | null>(null)
  useUnsaved(key !== null)
  const setUp = useMutation({
    mutationFn: api.setUpBackups,
    onError: () => {},
    onSuccess: (r) => {
      setKey(r.key)
      setMoving(false)
      qc.setQueryData(keys.backups, r.status)
    },
  })
  const pick = !status?.folder || moving
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <PageHeader>
        <Tooltip label="Back to Settings">
          <Link to="/settings" hash="machine" aria-label="Back to Settings" className={buttonVariants({ variant: 'quiet', size: 'icon-sm' })}>
            <ArrowLeft />
          </Link>
        </Tooltip>
        <h1 className="text-[15px] font-semibold tracking-tight">Backups</h1>
      </PageHeader>
      <div className="min-h-0 flex-1 overflow-y-auto scrollbar-thin">
        <div className="mx-auto w-full max-w-[508px] px-4 pt-8 pb-16 sm:px-6 sm:pt-16">
          {status ? (
            <Fading id={key ? 'key' : pick ? 'pick' : 'on'}>
              {key ? (
                <RecoveryKey value={key} onDone={() => setKey(null)} />
              ) : pick ? (
                <Pick
                  busy={setUp.isPending ? setUp.variables : null}
                  problem={setUp.error && humanError(setUp.error)}
                  onPick={(folder) => setUp.mutate(folder)}
                  onCancel={moving ? () => setMoving(false) : undefined}
                />
              ) : (
                <On
                  status={status}
                  onMove={() => {
                    setUp.reset()
                    setMoving(true)
                  }}
                />
              )}
            </Fading>
          ) : error ? (
            <p className="text-center text-[14.5px] text-muted-foreground">{humanError(error)}</p>
          ) : (
            <Skeleton className="h-56 rounded-3xl" />
          )}
        </div>
      </div>
    </div>
  )
}

const WHAT = 'Everything except the apps and sign-ins in the assistants’ computer. Encrypted.'

function Pick({ busy, problem, onPick, onCancel }: { busy: string | null; problem: string | null; onPick: (folder: string) => void; onCancel?: () => void }) {
  const places = useQuery({ queryKey: ['backupPlaces'], queryFn: api.backupPlaces })
  const [other, setOther] = useState<string | null>(null)
  if (!places.data && !places.error) return <Skeleton className="h-56 rounded-3xl" />
  const submit = (e: FormEvent) => {
    e.preventDefault()
    if (other?.trim()) onPick(other.trim())
  }
  return (
    <>
      <StepTitle>Back up every day</StepTitle>
      <div className="mt-8">
        <ConnectList>
          {places.data?.map((p) => (
            <ConnectRow key={p.path} icon={p.icon} name={p.name} line={p.detail} ready={false} onOpen={() => !busy && onPick(p.path)} />
          ))}
          {other === null ? <ConnectRow icon="folder" name="Another folder" ready={false} onOpen={() => setOther('')} /> : null}
        </ConnectList>
        {other === null ? null : (
          <form onSubmit={submit} className="mt-3 flex gap-2">
            <Input
              autoFocus
              value={other}
              onChange={(e) => setOther(e.target.value)}
              aria-label="Folder"
              placeholder="~/Backups"
              spellCheck={false}
              autoCapitalize="off"
              autoCorrect="off"
              maxLength={1000}
            />
            <Button type="submit" size="lg" loading={busy === other.trim() && !!busy} disabled={!other.trim()}>
              Use
            </Button>
          </form>
        )}
        {problem ? (
          <p role="alert" className="mt-3 text-center text-[14px] text-destructive">
            {problem}
          </p>
        ) : null}
      </div>
      <p className="mt-6 text-center text-[13.5px] text-pretty text-muted-foreground">{WHAT}</p>
      <div className="mt-6 flex justify-center">
        {onCancel ? (
          <Button variant="quiet" onClick={onCancel}>
            Cancel
          </Button>
        ) : (
          <Link to="/restore" className={buttonVariants({ variant: 'quiet' })}>
            Restore from a backup
          </Link>
        )}
      </div>
    </>
  )
}

function RecoveryKey({ value, onDone }: { value: string; onDone: () => void }) {
  return (
    <>
      <StepTitle>Your recovery key</StepTitle>
      <div className="mx-auto mt-8 flex max-w-xs items-center gap-2 rounded-3xl border bg-card py-5 pr-4 pl-6 shadow-soft">
        <code className="flex-1 text-[19px] leading-8 font-medium">
          <span className="block">{value.slice(0, 15)}</span>
          <span className="block">{value.slice(15)}</span>
        </code>
        <CopyButton text={value} what="recovery key" />
      </div>
      <p className="mt-6 text-center text-[13.5px] text-muted-foreground">Only this opens your backups. It isn’t shown again.</p>
      <Next>
        <Button size="lg" className="min-w-40" onClick={onDone}>
          I’ve saved it
        </Button>
      </Next>
    </>
  )
}

function On({ status: { folder, running, last, error }, onMove }: { status: BackupStatus; onMove: () => void }) {
  const qc = useQueryClient()
  const [asked, setAsked] = useState(false)
  const run = useMutation({ mutationFn: api.backUpNow, onSuccess: (s) => qc.setQueryData(keys.backups, s) })
  const off = useMutation({
    mutationFn: api.turnOffBackups,
    onSuccess: (s) => {
      setAsked(false)
      qc.setQueryData(keys.backups, s)
    },
  })
  const worked = last && `${formatRelative(last.at)} · ${formatBytes(last.sizeBytes)}`
  return (
    <>
      <StepTitle>{running ? 'Backing up…' : error ? 'The last backup didn’t work' : last ? 'igor is backed up' : 'No backup yet'}</StepTitle>
      <p aria-live="polite" className="mt-3 text-center text-[15px] first-letter:uppercase text-pretty text-muted-foreground">
        {running ? (worked ? `Before that: ${worked}` : folder!.name) : (error ?? worked)}
      </p>
      <Next>
        <Button size="lg" className="min-w-40" loading={running || run.isPending} onClick={() => run.mutate()}>
          {error ? 'Try again' : 'Back up now'}
        </Button>
      </Next>
      <div className="mt-10">
        <ConnectList>
          <ConnectRow icon={folder!.icon} name={folder!.name} line={folder!.detail ?? 'Every day'} ready={false} action="Change" onOpen={onMove} />
        </ConnectList>
      </div>
      <p className="mt-6 text-center text-[13.5px] text-pretty text-muted-foreground">{WHAT}</p>
      <div className="mt-6 flex justify-center gap-1">
        <Link to="/restore" className={buttonVariants({ variant: 'quiet' })}>
          Restore…
        </Link>
        <Button variant="quiet" onClick={() => setAsked(true)}>
          Turn off
        </Button>
      </div>
      <Confirm
        open={asked}
        onOpenChange={setAsked}
        title="Turn off backups?"
        description="The ones you have stay, and open with your recovery key."
        confirmLabel="Turn off"
        loading={off.isPending}
        onConfirm={() => off.mutate()}
      />
    </>
  )
}
