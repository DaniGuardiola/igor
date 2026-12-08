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

/** `primary`: signing in is what this page is for right now. `auto`: it's all the page is for, so the link is fetched unasked. */
export function ClaudeSignIn({
  brain,
  className,
  allowSignOut = false,
  primary = false,
  auto = false,
}: {
  brain: BrainStatus
  className?: string
  allowSignOut?: boolean
  primary?: boolean
  auto?: boolean
}) {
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
      if (!auto) toast.success('Claude is signed in.')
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
  const asked = useRef(false)
  const none = auto && signedOut && login.isSuccess && !login.data
  const some = !!login.data
  useEffect(() => {
    // also one that was there already: when it ends, that's said, and it isn't quietly replaced
    if (some) asked.current = true
    if (!none || asked.current) return
    asked.current = true
    start.mutate()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [none, some])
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

  // fetched unasked: the form is there already, its link comes
  const fetching = auto && !pending && !error
  if (!pending && !fetching) {
    return (
      <div className={cn('flex flex-col items-center gap-3', !primary && 'items-start gap-2', className)}>
        <Button variant={primary ? 'primary' : 'outline'} size={primary ? 'md' : 'sm'} loading={start.isPending} onClick={() => start.mutate()}>
          {start.isPending ? 'Getting the sign-in link…' : error ? 'Try again' : 'Sign in to Claude'}
        </Button>
        {error ? <p className="text-[13px] text-destructive">{error}</p> : null}
      </div>
    )
  }

  const value = code.trim()
  return (
    <div className={cn('flex w-full max-w-sm flex-col gap-3', className)}>
      {pending ? (
        <a href={pending.url} target="_blank" rel="noopener noreferrer" className={buttonVariants({ variant: value ? 'outline' : 'primary', size: auto ? 'lg' : 'md' })}>
          <span className="truncate">{auto ? 'Sign in to Claude' : `Open ${hostOf(pending.url)}`}</span>
          <ExternalLink />
        </a>
      ) : (
        <Button size="lg" loading>
          Sign in to Claude
        </Button>
      )}
      <form
        className="flex items-center gap-2"
        onSubmit={(e) => {
          e.preventDefault()
          if (value) submit.mutate(value)
        }}
      >
        <Input
          value={code}
          onChange={(e) => setCode(e.target.value)}
          placeholder="Paste the code you get"
          aria-label="Sign-in code"
          autoComplete="off"
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
          className="min-w-0 flex-1 sm:text-[13px]"
        />
        <Button type="submit" variant={value ? 'primary' : 'outline'} size={auto ? 'lg' : 'md'} loading={submit.isPending} disabled={!value || !pending}>
          Finish
        </Button>
      </form>
      {error ? <p className="text-[13px] text-destructive">{error}</p> : null}
      {auto ? null : (
        <button
          type="button"
          onClick={() => cancel.mutate()}
          disabled={cancel.isPending}
          className="self-center rounded text-[13px] text-muted-foreground outline-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring"
        >
          Cancel
        </button>
      )}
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
