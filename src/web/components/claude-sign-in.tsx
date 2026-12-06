// Sign in to Claude from the web app (a phone is enough): igor runs `claude setup-token` on its computer
// and shows the sign-in link; the owner signs in on claude.ai and pastes the code shown there back here.
// The resulting token is saved on the Mac and never comes back to the browser.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ExternalLink } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import type { BrainStatus } from '@shared/types'
import { Button, buttonVariants } from '@web/components/ui/button'
import { Input } from '@web/components/ui/input'
import { api, humanError } from '@web/lib/api'
import { keys } from '@web/lib/queries'
import { cn } from '@web/lib/utils'

const POLL_MS = 5_000
/** how long "Sign out of Claude" waits for the second tap */
const CONFIRM_MS = 4_000

/** `primary`: signing in is what this page is for right now */
export function ClaudeSignIn({ brain, className, allowSignOut = false, primary = false }: { brain: BrainStatus; className?: string; allowSignOut?: boolean; primary?: boolean }) {
  const qc = useQueryClient()
  const signedOut = brain.id === 'claude' && brain.state === 'signed_out'
  const login = useQuery({
    queryKey: keys.claudeLogin,
    queryFn: api.claudeLogin,
    enabled: signedOut,
    staleTime: 0,
    // brains.changed (SSE) refreshes this when a sign-in ends; polling covers a dropped stream
    refetchInterval: (q) => (q.state.data ? POLL_MS : false),
  })
  const [code, setCode] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [confirmSignOut, setConfirmSignOut] = useState(false)
  /** the sign-in in view is ending because of this form (finished, cancelled, refused) */
  const expectEnd = useRef(false)
  const hadLink = useRef(false)
  /** Cancel was pressed while the code was being checked: its failure is no news */
  const cancelled = useRef(false)
  useEffect(() => {
    if (!signedOut) setError(null)
  }, [signedOut])
  useEffect(() => {
    if (!confirmSignOut) return
    const t = setTimeout(() => setConfirmSignOut(false), CONFIRM_MS)
    return () => clearTimeout(t)
  }, [confirmSignOut])

  const refresh = (status?: BrainStatus) => {
    if (status) qc.setQueryData<BrainStatus[]>(keys.brains, (list) => list?.map((b) => (b.id === status.id ? status : b)))
    void qc.invalidateQueries({ queryKey: keys.brains })
    void qc.invalidateQueries({ queryKey: keys.setup })
  }
  const start = useMutation({
    mutationFn: api.startClaudeLogin,
    onMutate: () => setError(null),
    onSuccess: (l) => {
      setCode('')
      qc.setQueryData(keys.claudeLogin, l)
    },
    onError: (e) => setError(humanError(e)),
  })
  const submit = useMutation({
    mutationFn: (c: string) => api.submitClaudeCode(c),
    onMutate: () => {
      cancelled.current = false
      expectEnd.current = true
      setError(null)
    },
    onSuccess: (status) => {
      expectEnd.current = true
      qc.setQueryData(keys.claudeLogin, null)
      setCode('')
      refresh(status)
      toast.success('Claude is signed in.')
    },
    onError: (e) => {
      if (cancelled.current) return
      // a refused code ends the attempt (offer a fresh one); half a code doesn't (paste it again)
      expectEnd.current = true
      setError(humanError(e))
      void qc.invalidateQueries({ queryKey: keys.claudeLogin }).then(() => {
        if (qc.getQueryData(keys.claudeLogin)) expectEnd.current = false
      })
    },
  })
  const pending = login.data ?? null

  // The sign-in ended on igor's side (it ran out, the computer restarted, another device cancelled):
  // say so, so the owner doesn't sign in on claude.ai for a code nothing waits for.
  useEffect(() => {
    if (pending) {
      hadLink.current = true
      expectEnd.current = false
      return
    }
    if (hadLink.current && !expectEnd.current) setError('That sign-in link stopped working before it was used. Get a new one.')
    hadLink.current = false
    expectEnd.current = false
  }, [pending])
  const cancel = useMutation({
    mutationFn: api.cancelClaudeLogin,
    onMutate: () => {
      cancelled.current = true
      expectEnd.current = true
      setError(null)
    },
    onSettled: () => qc.setQueryData(keys.claudeLogin, null),
  })
  const signOut = useMutation({
    mutationFn: api.signOutClaude,
    onSuccess: (status) => refresh(status),
    onError: (e) => toast.error(humanError(e)),
  })

  if (brain.id !== 'claude') return null
  if (!signedOut) {
    if (!allowSignOut || brain.state === 'unavailable' || brain.state === 'waiting') return null
    // two taps: signing back in takes the whole claude.ai round trip
    return (
      <button
        type="button"
        disabled={signOut.isPending}
        onClick={() => {
          if (!confirmSignOut) return setConfirmSignOut(true)
          setConfirmSignOut(false)
          signOut.mutate()
        }}
        className={cn(
          'rounded text-[13px] underline underline-offset-2 outline-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring disabled:opacity-60',
          confirmSignOut ? 'text-destructive' : 'text-muted-foreground',
          className,
        )}
      >
        {confirmSignOut ? 'Tap again to sign out. Your assistants on Claude stop working until you sign in again.' : 'Sign out of Claude'}
      </button>
    )
  }

  if (!pending) {
    return (
      <div className={cn('space-y-2', className)}>
        <Button variant={primary ? 'primary' : 'outline'} size={primary ? 'md' : 'sm'} loading={start.isPending} onClick={() => start.mutate()}>
          {start.isPending ? 'Getting the sign-in link…' : error ? 'Try again' : 'Sign in to Claude'}
        </Button>
        {error ? <p className="text-[13px] text-destructive">{error}</p> : null}
      </div>
    )
  }

  const value = code.trim()
  const until = new Date(pending.expiresAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
  return (
    <div className={cn('rounded-xl border bg-background p-4', className)}>
      <ol className="space-y-4">
        <li>
          <p className="text-[13px] text-muted-foreground">1. Sign in with your Claude account</p>
          <a
            href={pending.url}
            target="_blank"
            rel="noopener noreferrer"
            className={cn(buttonVariants({ variant: 'outline', size: 'sm' }), 'mt-2 max-w-full')}
          >
            <span className="truncate">Open {hostOf(pending.url)}</span>
            <ExternalLink />
          </a>
        </li>
        <li>
          <p className="text-[13px] text-muted-foreground">
            2. Copy the code the page shows (it says to paste it into Claude Code: that's igor's Claude) and paste it here
          </p>
          <form
            className="mt-2 flex items-center gap-2"
            onSubmit={(e) => {
              e.preventDefault()
              if (value) submit.mutate(value)
            }}
          >
            <Input
              value={code}
              onChange={(e) => setCode(e.target.value)}
              placeholder="Code"
              aria-label="Sign-in code"
              autoComplete="off"
              autoCapitalize="off"
              autoCorrect="off"
              spellCheck={false}
              className="min-w-0 flex-1 font-mono sm:text-[13px]"
            />
            <Button type="submit" size="sm" loading={submit.isPending} disabled={!value}>
              Finish
            </Button>
          </form>
        </li>
      </ol>
      {error ? <p className="mt-3 text-[13px] text-destructive">{error}</p> : null}
      <p className="mt-3 text-[13px] text-muted-foreground">The link works until {until}.</p>
      <button
        type="button"
        onClick={() => cancel.mutate()}
        disabled={cancel.isPending}
        className="mt-3 rounded text-[13px] text-muted-foreground underline underline-offset-2 outline-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring"
      >
        Cancel
      </button>
    </div>
  )
}

function hostOf(url: string): string {
  try {
    return new URL(url).host
  } catch {
    return url
  }
}
