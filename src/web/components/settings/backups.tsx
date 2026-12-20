// Settings → Backups: where they go, how the last one went, and back to one.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { AlertCircle, Check, HardDrive, KeyRound } from 'lucide-react'
import { useState, type FormEvent } from 'react'
import { ConnectorIcon } from '@screens/icons'
import { LIST } from '@screens/look'
import { RowIcon } from '@screens/row-icon'
import type { BackupStatus } from '@shared/types'
import { ConnectList, ConnectRow } from '@web/components/setup/connect-list'
import { Fading } from '@web/components/ui/motion'
import { Next, StepTitle } from '@web/components/setup/step-frame'
import { Button, buttonVariants } from '@web/components/ui/button'
import { CopyButton } from '@web/components/ui/copy-button'
import { Confirm } from '@web/components/ui/dialog'
import { Input } from '@web/components/ui/input'
import { LoadError, Skeleton } from '@web/components/ui/misc'
import { Row } from '@web/components/ui/page'
import { Spinner } from '@web/components/ui/spinner'
import { api, humanError } from '@client/api'
import { keys, useBackups, useService } from '@client/queries'
import { useUnsaved } from '@web/lib/unsaved'
import { formatBytes, formatRelative } from '@client/format'

export function Backups() {
  const qc = useQueryClient()
  const { data: status, error, refetch, isFetching } = useBackups()
  const [moving, setMoving] = useState(false)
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
    <div>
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
              onKey={setKey}
              onMove={() => {
                setUp.reset()
                setMoving(true)
              }}
            />
          )}
        </Fading>
      ) : error ? (
        <LoadError text={humanError(error)} onRetry={() => void refetch()} loading={isFetching} />
      ) : (
        <Skeleton className="h-56 rounded-3xl" />
      )}
    </div>
  )
}

/** what there is to choose or to keep has the page to itself */
const STEP = 'mx-auto max-w-[460px] pt-8'

function Pick({ busy, problem, onPick, onCancel }: { busy: string | null; problem: string | null; onPick: (folder: string) => void; onCancel?: () => void }) {
  const places = useQuery({ queryKey: ['backupPlaces'], queryFn: api.backupPlaces })
  const [other, setOther] = useState<string | null>(null)
  if (!places.data && !places.error) return <Skeleton className="h-56 rounded-3xl" />
  const submit = (e: FormEvent) => {
    e.preventDefault()
    if (other?.trim()) onPick(other.trim())
  }
  return (
    <div className={STEP}>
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
      <p className="mt-6 text-center text-[13.5px] text-pretty text-muted-foreground">Everything except the apps and sign-ins in the assistants’ computer. Encrypted.</p>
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
    </div>
  )
}

function RecoveryKey({ value, onDone }: { value: string; onDone: () => void }) {
  return (
    <div className={STEP}>
      <StepTitle>Your recovery key</StepTitle>
      <div className="mx-auto mt-8 flex max-w-xs items-center gap-2 rounded-3xl border bg-card py-5 pr-4 pl-6 shadow-soft">
        <code className="flex-1 text-[19px] leading-8 font-medium">
          <span className="block">{value.slice(0, 15)}</span>
          <span className="block">{value.slice(15)}</span>
        </code>
        <CopyButton text={value} what="recovery key" />
      </div>
      <p className="mt-6 text-center text-[13.5px] text-muted-foreground">Only this opens your backups.</p>
      <Next>
        <Button size="lg" className="min-w-40" onClick={onDone}>
          I’ve saved it
        </Button>
      </Next>
    </div>
  )
}

function On({ status: { folder, running, last, error }, onKey, onMove }: { status: BackupStatus; onKey: (key: string) => void; onMove: () => void }) {
  const qc = useQueryClient()
  const isHere = useService().data?.machine.here
  const [asked, setAsked] = useState(false)
  const [askedKey, setAskedKey] = useState(false)
  const show = useMutation({ mutationFn: api.backupKey, onSuccess: (r) => onKey(r.key) })
  const run = useMutation({ mutationFn: api.backUpNow, onSuccess: (s) => qc.setQueryData(keys.backups, s) })
  const off = useMutation({
    mutationFn: api.turnOffBackups,
    onSuccess: (s) => {
      setAsked(false)
      qc.setQueryData(keys.backups, s)
    },
  })
  const worked = last && `${formatBytes(last.sizeBytes)} · ${formatRelative(last.at)}`
  return (
    <div className="pt-4">
      <div className={LIST}>
        <div aria-live="polite">
          <Row
            icon={
              running ? (
                <Spinner className="size-[18px] text-muted-foreground" />
              ) : error ? (
                <AlertCircle className="size-[18px] shrink-0 text-destructive" />
              ) : (
                <RowIcon of={last ? Check : HardDrive} />
              )
            }
            title={running ? 'Backing up…' : error ? 'The last backup didn’t work' : last ? 'Backed up' : 'No backup yet'}
            detail={(running ? null : error) ?? worked ?? undefined}
          >
            <Button variant="outline" size="sm" disabled={running} loading={run.isPending} onClick={() => run.mutate()}>
              {error ? 'Try again' : 'Back up now'}
            </Button>
          </Row>
        </div>
        <Row icon={<ConnectorIcon name={folder!.icon} className="size-[18px] shrink-0 text-muted-foreground" />} title={folder!.name} detail={folder!.detail ?? undefined}>
          <Button variant="quiet" size="sm" aria-label={`Change where, now ${folder!.name}`} onClick={onMove}>
            Change
          </Button>
        </Row>
        {isHere ? (
          <Row icon={<RowIcon of={KeyRound} />} title="Recovery key">
            <Button variant="quiet" size="sm" onClick={() => setAskedKey(true)}>
              Show
            </Button>
          </Row>
        ) : null}
      </div>
      <div className="mt-3 flex justify-between">
        <Link to="/restore" className={buttonVariants({ variant: 'quiet', size: 'sm' })}>
          Restore…
        </Link>
        <Button variant="destructive-ghost" size="sm" onClick={() => setAsked(true)}>
          Turn off
        </Button>
      </div>
      <Confirm
        open={asked}
        onOpenChange={setAsked}
        title="Turn off backups?"
        description="The ones you have stay, but open only with the recovery key you saved."
        confirmLabel="Turn off"
        loading={off.isPending}
        onConfirm={() => off.mutate()}
      />
      <Confirm
        open={askedKey}
        onOpenChange={setAskedKey}
        title="Show the recovery key?"
        description={show.error ? humanError(show.error) : undefined}
        confirmLabel="Show"
        loading={show.isPending}
        onConfirm={() => show.mutate()}
      />
    </div>
  )
}
