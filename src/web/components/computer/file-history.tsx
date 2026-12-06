// Per-file history (agents/ and shared/ are one local git repo): who changed what, the diff, and
// "Go back to this version" (writes the old content as a new version, so nothing is ever lost).
import { useQuery } from '@tanstack/react-query'
import { Bot, History, RotateCcw, User, Wand2 } from 'lucide-react'
import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import type { FileVersion } from '@shared/types'
import { AgentAvatar } from '@web/components/ui/avatar'
import { Button } from '@web/components/ui/button'
import { Confirm } from '@web/components/ui/dialog'
import { Empty, Skeleton } from '@web/components/ui/misc'
import { Spinner } from '@web/components/ui/spinner'
import { api, humanError } from '@web/lib/api'
import { keys, useAgents } from '@web/lib/queries'
import { cn, formatRelative } from '@web/lib/utils'

export function FileHistoryView({ path, onReverted }: { path: string; onReverted: () => void }) {
  const history = useQuery({ queryKey: keys.fileHistory(path), queryFn: () => api.fileHistory(path), staleTime: 0 })
  const [commit, setCommit] = useState<string | null>(null)
  const versions = history.data?.versions ?? []
  useEffect(() => {
    if (!commit && versions.length) setCommit(versions[0].commit)
  }, [commit, versions])

  if (history.isLoading)
    return (
      <div className="space-y-2 p-4">
        <Skeleton className="h-12" />
        <Skeleton className="h-12" />
      </div>
    )
  if (history.error) return <Empty title="Couldn't load the history" className="pt-16">{humanError(history.error)}</Empty>
  if (!history.data?.available || versions.length === 0)
    return (
      <Empty icon={<History />} title="No history yet" className="pt-16">
        Changes show up here about half a minute after they're made.
      </Empty>
    )
  const selected = versions.find((v) => v.commit === commit) ?? versions[0]
  return (
    <div className="flex h-full min-h-0 flex-col md:flex-row">
      <ul className="max-h-[38%] shrink-0 overflow-y-auto border-b scrollbar-thin md:max-h-none md:w-64 md:border-r md:border-b-0" aria-label="Versions">
        {versions.map((v, i) => (
          <li key={v.commit}>
            <button
              type="button"
              onClick={() => setCommit(v.commit)}
              aria-current={v.commit === selected.commit}
              className={cn(
                'flex w-full items-center gap-2.5 px-3.5 py-2.5 text-left transition-colors',
                v.commit === selected.commit ? 'bg-accent' : 'hover:bg-accent/50',
              )}
            >
              <Who who={v.who} />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[13.5px] font-medium">
                  {whoLabel(v.who)}
                  {v.deleted ? <span className="font-normal text-destructive"> · deleted</span> : null}
                </span>
                <span className="block text-[12px] text-muted-foreground">
                  {formatRelative(v.at)}
                  {i === 0 ? ' · current' : ''}
                </span>
              </span>
            </button>
          </li>
        ))}
      </ul>
      <VersionDiff key={selected.commit} path={path} version={selected} latest={selected.commit === versions[0].commit} onReverted={onReverted} />
    </div>
  )
}

const whoLabel = (who: string) => (who === 'you' ? 'You' : who === 'auto' ? 'Saved automatically' : who)

function Who({ who }: { who: string }) {
  const agents = useAgents()
  const agent = agents.data?.find((a) => a.name.trim().toLowerCase() === who.toLowerCase())
  if (agent) return <AgentAvatar name={agent.name} src={agent.avatar} size={26} />
  const Icon = who === 'you' ? User : who === 'auto' ? Wand2 : Bot
  return (
    <span className="flex size-[26px] shrink-0 items-center justify-center rounded-full bg-muted text-muted-foreground">
      <Icon className="size-3.5" strokeWidth={1.75} />
    </span>
  )
}

function VersionDiff({ path, version, latest, onReverted }: { path: string; version: FileVersion; latest: boolean; onReverted: () => void }) {
  const diff = useQuery({ queryKey: ['fileDiff', path, version.commit], queryFn: () => api.fileDiff(path, version.commit), staleTime: Infinity })
  const [confirm, setConfirm] = useState(false)
  const [busy, setBusy] = useState(false)
  const revert = async () => {
    setBusy(true)
    try {
      await api.revertFile(path, version.commit)
      toast.success('Done. The newer version is still in the history.')
      setConfirm(false)
      onReverted()
    } catch (e) {
      toast.error(humanError(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 items-center gap-2 border-b px-4 py-2">
        <p className="min-w-0 flex-1 truncate text-[12.5px] text-muted-foreground" title={version.message}>
          What changed {formatRelative(version.at)}
        </p>
        {!latest && !version.deleted ? (
          <Button variant="outline" size="xs" onClick={() => setConfirm(true)}>
            <RotateCcw /> Go back to this version
          </Button>
        ) : null}
      </div>
      <div className="min-h-0 flex-1 overflow-auto scrollbar-thin">
        {diff.isLoading ? (
          <div className="flex justify-center py-10 text-muted-foreground">
            <Spinner />
          </div>
        ) : diff.error ? (
          <p className="p-4 text-[13.5px] text-muted-foreground">{humanError(diff.error)}</p>
        ) : (
          <DiffLines patch={diff.data?.patch ?? ''} />
        )}
      </div>
      <Confirm
        open={confirm}
        onOpenChange={setConfirm}
        title="Go back to this version?"
        description="The file gets this version's text. What's there now stays in the history, so you can come back to it."
        confirmLabel="Go back"
        loading={busy}
        onConfirm={revert}
      />
    </div>
  )
}

/** A unified diff, minus git's headers: hunks, added and removed lines. */
export function DiffLines({ patch }: { patch: string }) {
  const lines = patch.split('\n').filter((l) => !/^(diff --git|index |--- |\+\+\+ |new file mode|deleted file mode|similarity index|rename (from|to) |\\ No newline)/.test(l))
  while (lines.length && lines[lines.length - 1] === '') lines.pop()
  if (lines.length === 0) return <p className="p-4 text-[13.5px] text-muted-foreground">No text changes in this version.</p>
  return (
    <pre className="py-2 font-mono text-[12.5px] leading-[1.6] whitespace-pre-wrap break-words">
      {lines.map((l, i) => {
        const kind = l.startsWith('@@') ? 'hunk' : l.startsWith('+') ? 'add' : l.startsWith('-') ? 'del' : 'ctx'
        // the first hunk header says nothing useful; later ones mark a jump
        if (kind === 'hunk') return i === 0 ? null : <div key={i} className="my-1 border-t border-dashed" />
        return (
          <div key={i} className={cn('flex pr-4', kind === 'add' && 'bg-success-soft', kind === 'del' && 'bg-destructive-soft')}>
            <span
              aria-hidden="true"
              className={cn('w-8 shrink-0 text-center select-none', kind === 'add' ? 'text-success' : kind === 'del' ? 'text-destructive' : 'text-transparent')}
            >
              {kind === 'add' ? '+' : kind === 'del' ? '−' : ' '}
            </span>
            <span className={cn('min-w-0 flex-1', kind === 'ctx' ? 'text-muted-foreground' : 'text-foreground')}>
              {kind === 'add' || kind === 'del' ? <span className="sr-only">{kind === 'add' ? 'Added: ' : 'Removed: '}</span> : null}
              {l.slice(1) || ' '}
            </span>
          </div>
        )
      })}
    </pre>
  )
}
