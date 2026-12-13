// Settings → the machine igor runs on (its name is the title): whether igor starts with it, and the `igor` command.
// Whoever looks at this may be somewhere else, so every word about the machine comes from what igor says of itself.
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { ChevronRight } from 'lucide-react'
import type { ReactNode } from 'react'
import { Button, buttonVariants } from '@web/components/ui/button'
import { CopyButton } from '@web/components/ui/copy-button'
import { Section, Skeleton } from '@web/components/ui/misc'
import { Switch } from '@web/components/ui/switch'
import { api, humanError } from '@web/lib/api'
import { CHOOSE_IGOR, isDesktopApp } from '@web/lib/desktop'
import { keys, useBackups, useCommand, useService } from '@web/lib/queries'
import { cn, formatRelative } from '@web/lib/utils'

export function MachineSection() {
  const service = useService()
  const s = service.data
  return (
    <Section id="machine" title={s ? s.machine.name : 'igor’s computer'} description="Where igor runs. Your assistants work while it is on and awake, also when no window is open.">
      {s ? (
        <ul className="divide-y overflow-hidden rounded-2xl border bg-card shadow-soft">
          {s.startsAtLogin === null ? <Row title="Started in a terminal">igor stops when that terminal does. Run bun igor start to keep it running.</Row> : <AtLogin on={s.startsAtLogin} />}
          <Command />
          <Backups />
          {isDesktopApp() ? (
            <Row
              title="This window"
              action={
                <a href={CHOOSE_IGOR} className={buttonVariants({ variant: 'outline', size: 'sm' })}>
                  Change…
                </a>
              }
            >
              Shows igor on {s.machine.name}.
            </Row>
          ) : null}
          <Row title="Version">
            {s.version}
            {s.build === null ? ', from source' : ` (${s.build})`}
          </Row>
        </ul>
      ) : service.error ? (
        <p className="text-[14px] text-muted-foreground">{humanError(service.error)}</p>
      ) : (
        <Skeleton className="h-36 rounded-2xl" />
      )}
    </Section>
  )
}

function Row({ title, children, action }: { title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <li className="flex items-center gap-4 px-4 py-3.5">
      <div className="min-w-0 flex-1">
        <p className="text-[14.5px] font-medium">{title}</p>
        <div className="mt-0.5 text-[13px] leading-relaxed text-muted-foreground">{children}</div>
      </div>
      {action}
    </li>
  )
}

function Backups() {
  const b = useBackups().data
  if (!b) return null
  const last = b.last ? `${b.folder?.name}, ${formatRelative(b.last.at)}` : b.folder?.name
  return (
    <li className="relative flex items-center gap-4 px-4 py-3.5 transition-colors hover:bg-accent/50">
      <div className="min-w-0 flex-1">
        <Link to="/settings/backups" className="rounded text-[14.5px] font-medium outline-none after:absolute after:inset-0 focus-visible:ring-[3px] focus-visible:ring-ring">
          Backups
        </Link>
        <p className={cn('mt-0.5 truncate text-[13px] leading-relaxed text-muted-foreground', b.error && 'text-destructive')}>{!b.folder ? 'Off' : b.running ? 'Backing up…' : (b.error ?? last)}</p>
      </div>
      <ChevronRight className="size-4 shrink-0 text-subtle-foreground" />
    </li>
  )
}

function AtLogin({ on }: { on: boolean }) {
  const qc = useQueryClient()
  const save = useMutation({
    mutationFn: api.setStartsAtLogin,
    onSuccess: (s) => qc.setQueryData(keys.service, s),
  })
  const shown = save.isPending ? save.variables : on
  return (
    <Row title="Start at login" action={<Switch aria-label="Start at login" checked={shown} disabled={save.isPending} onCheckedChange={(v) => save.mutate(v)} />}>
      {shown ? 'igor starts by itself when you log in.' : 'After a restart, igor waits until you open it.'}
    </Row>
  )
}

function Command() {
  const qc = useQueryClient()
  const command = useCommand()
  const link = useMutation({
    mutationFn: api.linkCommand,
    onSuccess: (s) => qc.setQueryData(keys.command, s),
  })
  const c = command.data
  if (!c) return null
  return (
    <Row
      title="igor in the terminal"
      action={
        c.path ? null : (
          <Button variant="outline" size="sm" loading={link.isPending} onClick={() => link.mutate()}>
            Add command
          </Button>
        )
      }
    >
      {c.path ? (
        <>
          Type <Code>igor</Code> to ask an assistant or see how things are. It is at <Code>{c.path}</Code>.
        </>
      ) : (
        <>
          Puts a link to the app’s <Code>igor</Code> command at <Code>{c.target}</Code>. Nothing else changes.
        </>
      )}
      {c.path && c.pathHint ? (
        <div className="mt-2">
          Your terminal doesn’t look there yet. Paste this in it once, then open a new one:
          <div className="mt-1.5 flex items-center gap-1 rounded-xl bg-muted py-1 pr-1 pl-3">
            <code className="min-w-0 flex-1 text-[12.5px] break-words text-foreground">{c.pathHint}</code>
            <CopyButton text={c.pathHint} what="command" />
          </div>
        </div>
      ) : null}
    </Row>
  )
}

const Code = ({ children }: { children: ReactNode }) => <code className="rounded bg-muted px-1 py-px text-[12.5px] break-words text-foreground">{children}</code>
