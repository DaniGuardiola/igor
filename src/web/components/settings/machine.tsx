// Settings → the machine igor runs on: whether igor starts with it, and the `igor` command. Whoever looks at this may be
// somewhere else, so every word about the machine comes from what igor says of itself.
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { api, humanError } from '@client/api'
import { keys, useCommand, useService } from '@client/queries'
import { LIST } from '@screens/look'
import { buttonVariants } from '@web/components/ui/button'
import { CopyButton } from '@web/components/ui/copy-button'
import { Button, LoadError, Row, Skeleton, SwitchRow } from '@web/components/ui/index'
import { CHOOSE_IGOR, isDesktopApp } from '@web/lib/desktop'

export function Machine() {
  const service = useService()
  const s = service.data
  if (!s) return service.error ? <LoadError text={humanError(service.error)} onRetry={() => void service.refetch()} loading={service.isFetching} /> : <Skeleton className="mt-4 h-48 rounded-2xl" />
  return (
    <div className={`mt-4 ${LIST}`}>
      {s.startsAtLogin === null ? <Row title="Started in a terminal" detail="It stops when that terminal does" /> : <AtLogin on={s.startsAtLogin} />}
      <Command />
      {isDesktopApp() ? (
        <Row title="This window" detail={s.machine.name}>
          <a href={CHOOSE_IGOR} className={buttonVariants({ variant: 'outline', size: 'sm' })}>
            Change…
          </a>
        </Row>
      ) : null}
      <Row title="Version">{`${s.version}${s.build === null ? ', from source' : ` (${s.build})`}`}</Row>
    </div>
  )
}

function AtLogin({ on }: { on: boolean }) {
  const qc = useQueryClient()
  const save = useMutation({
    mutationFn: api.setStartsAtLogin,
    onSuccess: (s) => qc.setQueryData(keys.service, s),
  })
  return <SwitchRow title="Start at login" checked={save.isPending ? save.variables : on} onChange={(v) => save.mutate(v)} />
}

function Command() {
  const qc = useQueryClient()
  const c = useCommand().data
  const link = useMutation({
    mutationFn: api.linkCommand,
    onSuccess: (s) => qc.setQueryData(keys.command, s),
  })
  if (!c) return null
  return (
    <>
      <Row title="igor in the terminal" detail={c.path ?? c.target}>
        {c.path ? null : (
          <Button variant="outline" size="sm" loading={link.isPending} onPress={() => link.mutate()}>
            Add
          </Button>
        )}
      </Row>
      {c.path && c.pathHint ? (
        <Row title="Paste this in your terminal once" detail={c.pathHint}>
          <CopyButton text={c.pathHint} what="command" />
        </Row>
      ) : null}
    </>
  )
}
