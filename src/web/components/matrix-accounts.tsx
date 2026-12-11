// Settings → Matrix: the owner's own Matrix ID (whom the assistants write to) and the Matrix accounts
// the assistants use, one each. Adding one goes step by step (connect-screen.tsx).
import { useQueryClient } from '@tanstack/react-query'
import { MessageSquare, Plus, Trash2 } from 'lucide-react'
import { useState } from 'react'
import { toast } from 'sonner'
import type { MatrixAccount, OwnerProfile } from '@shared/types'
import { fixable, MatrixFix, MatrixPill } from '@web/components/matrix-state'
import { ConnectDialog, ConnectMatrix } from '@web/components/setup/connect-screen'
import { Button } from '@web/components/ui/button'
import { Confirm } from '@web/components/ui/dialog'
import { Hint, Input, Label } from '@web/components/ui/input'
import { Section, Skeleton } from '@web/components/ui/misc'
import { api, humanError } from '@web/lib/api'
import { keys, useMatrixAccounts, useProfile, useSaveProfile } from '@web/lib/queries'
import { asMatrixId, MATRIX_ID } from '@shared/matrix-id'
import { useUnsaved } from '@web/lib/unsaved'
import { cn } from '@web/lib/utils'

export function MatrixSection() {
  return (
    <Section id="matrix" title="Matrix" description="Chat with your assistants from Element, Beeper or any Matrix app. Each assistant uses a Matrix account of its own.">
      <div className="space-y-4">
        <YourMatrixId />
        <Accounts />
      </div>
    </Section>
  )
}

function YourMatrixId() {
  const profile = useProfile()
  if (profile.isLoading) return <Skeleton className="h-28 rounded-2xl" />
  return <MatrixIdForm key={profile.data?.matrixUserId ?? ''} profile={profile.data ?? null} />
}

function MatrixIdForm({ profile }: { profile: OwnerProfile | null }) {
  const save = useSaveProfile()
  const saved = profile?.matrixUserId ?? ''
  const [value, setValue] = useState(saved)
  // what's saved: "sam" is @sam:matrix.org
  const trimmed = asMatrixId(value)
  const invalid = trimmed !== '' && !MATRIX_ID.test(trimmed)
  const canSave = !!profile && trimmed !== saved && !invalid
  useUnsaved(trimmed !== saved)
  return (
    <form
      className="rounded-2xl border bg-card p-4 shadow-soft sm:p-5"
      onSubmit={(e) => {
        e.preventDefault()
        if (!profile || !canSave) return
        save.mutate({ name: profile.name, matrixUserId: trimmed || null }, { onSuccess: () => toast.success('Saved') })
      }}
    >
      <Label htmlFor="matrix-you">Your Matrix ID</Label>
      <div className="flex gap-2">
        <div className="min-w-0 flex-1">
          <Input
            id="matrix-you"
            value={value}
            onChange={(e) => setValue(e.target.value)}
            placeholder="@you:beeper.com"
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            disabled={!profile}
            aria-invalid={invalid || undefined}
          />
        </div>
        <Button type="submit" variant="outline" className="h-11" loading={save.isPending} disabled={!canSave}>
          Save
        </Button>
      </div>
      <Hint className={invalid ? 'text-destructive' : undefined}>
        {!profile
          ? 'Add your name above first.'
          : invalid
            ? 'A Matrix ID looks like @name:server.com'
            : trimmed && trimmed !== value.trim()
              ? `Saved as ${trimmed}`
              : 'The account you chat from. Your assistants only answer this one.'}
      </Hint>
    </form>
  )
}

function Accounts() {
  const accounts = useMatrixAccounts()
  const [adding, setAdding] = useState(false)
  const [removing, setRemoving] = useState<MatrixAccount | null>(null)
  return (
    <div className="space-y-3">
      {accounts.isLoading ? (
        <Skeleton className="h-24 rounded-2xl" />
      ) : accounts.error ? (
        <p className="text-[14px] text-muted-foreground">{humanError(accounts.error)}</p>
      ) : accounts.data && accounts.data.length > 0 ? (
        <ul className="divide-y overflow-hidden rounded-2xl border bg-card shadow-soft">
          {accounts.data.map((a) => (
            <li key={a.id} className="flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-3">
              <span className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-muted text-foreground/80">
                <MessageSquare className="size-[18px]" strokeWidth={1.75} />
              </span>
              <div className="min-w-0 flex-1 basis-48">
                <p className="truncate text-[14.5px] font-medium" title={a.userId}>
                  {a.userId}
                </p>
                <p className={cn('text-[13px] text-muted-foreground', a.state === 'connected' ? 'truncate' : 'break-words')}>
                  {a.state !== 'connected' && a.detail ? a.detail : a.inUseBy ? `Used by ${a.inUseBy}` : 'Not used by an assistant yet'}
                </p>
              </div>
              <div className="ml-auto flex shrink-0 items-center gap-3">
                {fixable(a.state) ? null : <MatrixPill state={a.state} className="max-sm:hidden" />}
                <MatrixFix id={a.id} state={a.state} />
                <Button variant="quiet" size="icon-sm" aria-label={`Remove ${a.userId}`} onClick={() => setRemoving(a)}>
                  <Trash2 />
                </Button>
              </div>
            </li>
          ))}
        </ul>
      ) : null}
      <Button variant="outline" size="sm" onClick={() => setAdding(true)}>
        <Plus /> Add an account for an assistant
      </Button>
      {adding ? (
        <ConnectDialog what="matrix" title="Matrix" onClose={() => setAdding(false)}>
          <ConnectMatrix onDone={() => setAdding(false)} />
        </ConnectDialog>
      ) : null}
      {removing ? <RemoveAccount account={removing} onClose={() => setRemoving(null)} /> : null}
    </div>
  )
}

function RemoveAccount({ account, onClose }: { account: MatrixAccount; onClose: () => void }) {
  const qc = useQueryClient()
  const [busy, setBusy] = useState(false)
  const remove = async () => {
    setBusy(true)
    try {
      await api.removeMatrixAccount(account.id)
      qc.setQueryData(keys.matrixAccounts, (list: MatrixAccount[] | undefined) => list?.filter((a) => a.id !== account.id))
      void qc.invalidateQueries({ queryKey: keys.matrixAccounts })
      void qc.invalidateQueries({ queryKey: keys.agents })
      void qc.invalidateQueries({ queryKey: keys.setup })
      toast(`Removed ${account.userId}`)
      onClose()
    } catch (e) {
      toast.error(humanError(e))
      setBusy(false)
    }
  }
  return (
    <Confirm
      open
      onOpenChange={(o) => !o && onClose()}
      title={`Remove ${account.userId}?`}
      description={account.inUseBy ? `${account.inUseBy} stops chatting on Matrix. Their conversation here stays.` : 'igor signs out of it and forgets the session.'}
      confirmLabel="Remove"
      destructive
      loading={busy}
      onConfirm={() => void remove()}
    />
  )
}
