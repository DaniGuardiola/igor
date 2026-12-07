// Settings → Matrix: the owner's own Matrix ID (whom the assistants write to) and the Matrix accounts
// the assistants use, one each. Adding one signs in once; igor keeps the session, never the password.
import { useQueryClient } from '@tanstack/react-query'
import { MessageSquare, Plus, Trash2 } from 'lucide-react'
import { useRef, useState, type ReactNode } from 'react'
import { toast } from 'sonner'
import type { MatrixAccountNeeds, MatrixEncryption } from '@shared/api'
import type { MatrixAccount, OwnerProfile } from '@shared/types'
import { Button } from '@web/components/ui/button'
import { CopyButton } from '@web/components/ui/copy-button'
import { Confirm, Dialog } from '@web/components/ui/dialog'
import { Hint, Input, Label } from '@web/components/ui/input'
import { Section, Skeleton } from '@web/components/ui/misc'
import { Pill } from '@web/components/ui/pill'
import { api, ApiError, humanError } from '@web/lib/api'
import { keys, useMatrixAccounts, useProfile, useSaveProfile } from '@web/lib/queries'
import { useUnsaved } from '@web/lib/unsaved'

export const DEFAULT_HOMESERVER = 'https://matrix-client.matrix.org'
const MATRIX_ID = /^@[^:\s]+:[^\s:]+(:\d+)?$/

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
  const trimmed = value.trim()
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
        {!profile ? 'Add your name above first.' : invalid ? 'A Matrix ID looks like @name:server.com' : 'The account you chat from. Your assistants only answer this one.'}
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
                  {a.state === 'error' && a.detail ? <span className="text-destructive">{a.detail}</span> : a.inUseBy ? `Used by ${a.inUseBy}` : 'Not used by an assistant yet'}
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
  /** what's still to decide after the sign-in, for an account that has encryption from another app */
  const [needs, setNeeds] = useState<MatrixAccountNeeds | null>(null)
  const [recoveryKey, setRecoveryKey] = useState('')
  const passwordRef = useRef<HTMLInputElement>(null)
  const ready = username.trim() !== '' && password !== '' && homeserver.trim() !== ''

  const submit = async (encryption?: MatrixEncryption) => {
    if (!ready || busy) return
    setBusy(true)
    setError(null)
    try {
      const account = await api.addMatrixAccount({ homeserver: homeserver.trim(), username: username.trim(), password, encryption })
      qc.setQueryData(keys.matrixAccounts, (list: MatrixAccount[] | undefined) => [...(list ?? []).filter((a) => a.id !== account.id), account])
      void qc.invalidateQueries({ queryKey: keys.matrixAccounts })
      void qc.invalidateQueries({ queryKey: keys.setup })
      toast.success(`Added ${account.userId}`)
      onClose()
    } catch (e) {
      setBusy(false)
      const next = e instanceof ApiError ? (e.body.needs as MatrixAccountNeeds | undefined) : undefined
      if (next) {
        // the first time it's a question; asked again, something was wrong with the answer
        setError(
          next.kind !== needs?.kind
            ? null
            : next.kind === 'approval'
              ? `${host} has no OK for ${username.trim()} yet. If you gave one, it was for the account that was signed in on that page.`
              : humanError(e),
        )
        setNeeds(next)
        return
      }
      setError(humanError(e))
      setNeeds(null)
      setPassword('')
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

  const problem = error ? (
    <p id="matrix-add-error" role="alert" className="rounded-xl bg-destructive-soft px-3 py-2 text-[13.5px] text-destructive">
      {error}
    </p>
  ) : null

  if (needs)
    return (
      <EncryptionDialog
        needs={needs}
        account={username.trim()}
        host={host}
        busy={busy}
        problem={problem}
        recoveryKey={recoveryKey}
        onRecoveryKey={setRecoveryKey}
        onAnswer={(how) => void submit(how)}
        onClose={onClose}
      />
    )

  return (
    <Dialog
      open
      onOpenChange={(o) => !o && !busy && onClose()}
      filled={!!username || !!password}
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
            <Input id="matrix-server" value={homeserver} onChange={(e) => setHomeserver(e.target.value)} placeholder={DEFAULT_HOMESERVER} autoComplete="url" autoCapitalize="none" spellCheck={false} />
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
        {problem}
      </form>
    </Dialog>
  )
}

/** The account was open in an app like Element before, which gave it keys: use those, or make new ones. */
function EncryptionDialog({
  needs,
  account,
  host,
  busy,
  problem,
  recoveryKey,
  onRecoveryKey,
  onAnswer,
  onClose,
}: {
  needs: MatrixAccountNeeds
  account: string
  host: string
  busy: boolean
  problem: ReactNode
  recoveryKey: string
  onRecoveryKey: (v: string) => void
  onAnswer: (how: MatrixEncryption) => void
  onClose: () => void
}) {
  const shell = { open: true, onOpenChange: (o: boolean) => void (!o && !busy && onClose()), filled: true }
  const cancel = (
    <Button variant="ghost" onClick={onClose} disabled={busy}>
      Cancel
    </Button>
  )
  if (needs.kind === 'approval')
    return (
      <Dialog
        {...shell}
        title={`Allow it on ${host}`}
        description={`${host} wants your OK before ${account} gets new encryption keys.`}
        footer={
          <>
            {cancel}
            <Button onClick={() => onAnswer({ startOver: true })} loading={busy}>
              {busy ? 'Checking…' : 'I allowed it'}
            </Button>
          </>
        }
      >
        <div className="space-y-4 pb-1">
          <ol className="list-decimal space-y-1.5 pl-5 text-[14px] leading-relaxed text-muted-foreground">
            <li>Copy the address, and open it in a private window of your browser. (In a normal one you may be signed in as yourself, and the OK would be for your own account.)</li>
            <li>
              Sign in there as <span className="font-medium text-foreground">{account}</span>, and allow the reset.
            </li>
            <li>Come back here within 10 minutes.</li>
          </ol>
          <div className="flex items-center gap-1 rounded-xl border py-1 pr-1 pl-3">
            <span className="min-w-0 flex-1 truncate text-[13px] text-muted-foreground select-all">{needs.url}</span>
            <CopyButton text={needs.url} what="address" />
          </div>
          {problem}
        </div>
      </Dialog>
    )
  const startOver = (
    <Button variant="outline" size="sm" onClick={() => onAnswer({ startOver: true })} disabled={busy}>
      Start over
    </Button>
  )
  return (
    <Dialog
      {...shell}
      title="This account was used before"
      description={`Another app, like Element, set up the encryption of ${account}.${needs.recoveryKey ? ' igor needs its recovery key to join in.' : ''}`}
      footer={
        <>
          {cancel}
          {needs.recoveryKey ? (
            <Button type="submit" form="matrix-recovery" loading={busy} disabled={!recoveryKey.trim()}>
              {busy ? 'Setting up…' : 'Continue'}
            </Button>
          ) : null}
        </>
      }
    >
      <form
        id="matrix-recovery"
        className="space-y-4 pb-1"
        onSubmit={(e) => {
          e.preventDefault()
          if (recoveryKey.trim()) onAnswer({ recoveryKey: recoveryKey.trim() })
        }}
      >
        {needs.recoveryKey ? (
          <div>
            <Label htmlFor="matrix-recovery-key">Recovery key</Label>
            <Input
              id="matrix-recovery-key"
              type="password"
              value={recoveryKey}
              onChange={(e) => onRecoveryKey(e.target.value)}
              placeholder="EsTc …"
              autoComplete="off"
              spellCheck={false}
              autoFocus
              aria-invalid={problem ? true : undefined}
              aria-describedby={problem ? 'matrix-add-error' : undefined}
            />
            <Hint>The long code that app gave you to keep. igor uses it once and forgets it.</Hint>
          </div>
        ) : null}
        {problem}
        <div className="rounded-xl border px-3.5 py-3">
          <p className="text-[14px] font-medium">{needs.recoveryKey ? 'Don’t have it?' : 'Give it new encryption'}</p>
          <p className="mt-0.5 mb-3 text-[13.5px] leading-relaxed text-muted-foreground">
            Start over with new keys. The account’s old encrypted messages can’t be read any more, and other apps it’s signed in to lose their trust. For an account that’s only for your assistant,
            that’s fine.
          </p>
          {startOver}
        </div>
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
      description={account.inUseBy ? `${account.inUseBy} stops chatting on Matrix. Their conversation here stays.` : 'igor signs out of it and forgets the session.'}
      confirmLabel="Remove"
      destructive
      loading={busy}
      onConfirm={() => void remove()}
    />
  )
}
