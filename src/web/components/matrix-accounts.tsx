// Settings → Matrix: the owner's own Matrix ID (whom the assistants write to) and the Matrix accounts
// the assistants use, one each. Adding one signs in once; igor keeps the session, never the password.
import { useQueryClient } from '@tanstack/react-query'
import { MessageSquare, Plus, Trash2 } from 'lucide-react'
import { useRef, useState } from 'react'
import { toast } from 'sonner'
import type { MatrixAccount, OwnerProfile } from '@shared/types'
import { Button } from '@web/components/ui/button'
import { Confirm, Dialog } from '@web/components/ui/dialog'
import { Hint, Input, Label } from '@web/components/ui/input'
import { Section, Skeleton } from '@web/components/ui/misc'
import { Pill } from '@web/components/ui/pill'
import { api, humanError } from '@web/lib/api'
import { keys, useMatrixAccounts, useProfile, useSaveProfile } from '@web/lib/queries'

export const DEFAULT_HOMESERVER = 'https://matrix-client.matrix.org'
const MATRIX_ID = /^@[^:\s]+:[^\s:]+(:\d+)?$/

export function MatrixSection() {
  return (
    <Section
      id="matrix"
      title="Matrix"
      description="Chat with your assistants from Element, Beeper or any Matrix app. Each assistant uses a Matrix account of its own."
    >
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
  const trimmed = value.trim()
  const invalid = trimmed !== '' && !MATRIX_ID.test(trimmed)
  const canSave = !!profile && trimmed !== saved && !invalid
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
    <div>
      {accounts.isLoading ? (
        <Skeleton className="h-24 rounded-2xl" />
      ) : accounts.error ? (
        <p className="text-[14px] text-muted-foreground">{humanError(accounts.error)}</p>
      ) : accounts.data && accounts.data.length > 0 ? (
        <ul className="divide-y overflow-hidden rounded-2xl border bg-card shadow-soft">
          {accounts.data.map((a) => (
            <li key={a.id} className="flex items-center gap-3 px-4 py-3">
              <span className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-muted text-foreground/80">
                <MessageSquare className="size-[18px]" strokeWidth={1.75} />
              </span>
              <div className="min-w-0 flex-1">
                <p className="truncate text-[14.5px] font-medium" title={a.userId}>
                  {a.userId}
                </p>
                <p className="truncate text-[13px] text-muted-foreground">
                  {a.state === 'error' && a.detail ? (
                    <span className="text-destructive">{a.detail}</span>
                  ) : a.inUseBy ? (
                    `Used by ${a.inUseBy}`
                  ) : (
                    'Not used by an assistant yet'
                  )}
                </p>
              </div>
              {a.state !== 'connected' ? (
                <Pill tone={a.state === 'error' ? 'danger' : 'neutral'} dot className="max-sm:hidden">
                  {a.state === 'error' ? 'Not working' : 'Off'}
                </Pill>
              ) : null}
              <Button variant="quiet" size="icon-sm" aria-label={`Remove ${a.userId}`} onClick={() => setRemoving(a)}>
                <Trash2 />
              </Button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="rounded-2xl border border-dashed px-4 py-3.5 text-[13.5px] leading-relaxed text-muted-foreground">
          No Matrix accounts yet. Make a free one for your assistant (for example at{' '}
          <a href="https://app.element.io/#/register" target="_blank" rel="noreferrer" className="underline underline-offset-2 hover:text-foreground">
            app.element.io
          </a>
          ), then sign in to it here.
        </p>
      )}
      <Button variant="outline" size="sm" className="mt-3" onClick={() => setAdding(true)}>
        <Plus /> Add a Matrix account for your assistants
      </Button>
      {adding ? <AddAccountDialog onClose={() => setAdding(false)} /> : null}
      {removing ? <RemoveAccount account={removing} onClose={() => setRemoving(null)} /> : null}
    </div>
  )
}

function AddAccountDialog({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient()
  const [homeserver, setHomeserver] = useState(DEFAULT_HOMESERVER)
  const [editServer, setEditServer] = useState(false)
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const passwordRef = useRef<HTMLInputElement>(null)
  const ready = username.trim() !== '' && password !== '' && homeserver.trim() !== ''

  const submit = async () => {
    if (!ready || busy) return
    setBusy(true)
    setError(null)
    try {
      const account = await api.addMatrixAccount({ homeserver: homeserver.trim(), username: username.trim(), password })
      qc.setQueryData(keys.matrixAccounts, (list: MatrixAccount[] | undefined) => [...(list ?? []).filter((a) => a.id !== account.id), account])
      void qc.invalidateQueries({ queryKey: keys.matrixAccounts })
      void qc.invalidateQueries({ queryKey: keys.setup })
      toast.success(`Added ${account.userId}`)
      onClose()
    } catch (e) {
      setError(humanError(e))
      setPassword('')
      setBusy(false)
      // back where you'd type again (the Sign in button just turned off)
      requestAnimationFrame(() => passwordRef.current?.focus())
    }
  }

  const host = (() => {
    try {
      const h = new URL(homeserver.includes('://') ? homeserver : `https://${homeserver}`).host
      return h === 'matrix-client.matrix.org' ? 'matrix.org' : h
    } catch {
      return homeserver
    }
  })()

  return (
    <Dialog
      open
      onOpenChange={(o) => !o && !busy && onClose()}
      title="Add a Matrix account"
      description="Sign in to the account your assistant will chat from. Use a separate account, not your own."
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button type="submit" form="matrix-add" loading={busy} disabled={!ready}>
            {busy ? 'Signing in…' : 'Sign in'}
          </Button>
        </>
      }
    >
      <form
        id="matrix-add"
        className="space-y-4 pb-1"
        onSubmit={(e) => {
          e.preventDefault()
          void submit()
        }}
      >
        <div>
          <Label htmlFor="matrix-user">Username</Label>
          <Input
            id="matrix-user"
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            placeholder="my-assistant or @my-assistant:matrix.org"
            autoComplete="username"
            autoCapitalize="none"
            spellCheck={false}
            autoFocus
          />
          {editServer ? null : (
            <p className="mt-1.5 flex flex-wrap items-center gap-1.5 text-[13px] text-muted-foreground">
              On <span className="text-foreground/80">{host}</span>
              <button
                type="button"
                onClick={() => setEditServer(true)}
                className="rounded underline underline-offset-2 outline-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring"
              >
                Change
              </button>
            </p>
          )}
        </div>
        {editServer ? (
          <div>
            <Label htmlFor="matrix-server">Homeserver</Label>
            <Input
              id="matrix-server"
              value={homeserver}
              onChange={(e) => setHomeserver(e.target.value)}
              placeholder={DEFAULT_HOMESERVER}
              autoComplete="url"
              autoCapitalize="none"
              spellCheck={false}
            />
          </div>
        ) : null}
        <div>
          <Label htmlFor="matrix-password">Password</Label>
          <Input
            ref={passwordRef}
            id="matrix-password"
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            autoComplete="current-password"
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? 'matrix-add-error' : undefined}
          />
          <Hint>Used once to sign in. igor keeps the session, not the password.</Hint>
        </div>
        {error ? (
          <p id="matrix-add-error" role="alert" className="rounded-xl bg-destructive-soft px-3 py-2 text-[13.5px] text-destructive">
            {error}
          </p>
        ) : null}
      </form>
    </Dialog>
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
      description={
        account.inUseBy
          ? `${account.inUseBy} stops chatting on Matrix. Their conversation here stays.`
          : 'igor signs out of it and forgets the session.'
      }
      confirmLabel="Remove"
      destructive
      loading={busy}
      onConfirm={() => void remove()}
    />
  )
}
