// Sign in to ChatGPT from the web app (a phone is enough): igor starts Codex's device sign-in and shows
// the link and one-time code; the brain flips to ready by itself when the owner finishes.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ExternalLink } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import type { BrainStatus } from '@shared/types'
import { Button, buttonVariants } from '@web/components/ui/button'
import { CopyButton } from '@web/components/ui/copy-button'
import { Spinner } from '@web/components/ui/spinner'
import { api } from '@web/lib/api'
import { keys } from '@web/lib/queries'
import { cn } from '@web/lib/utils'

const POLL_MS = 3_000

/** `primary`: signing in is what this page is for right now. `auto`: it's all the page is for, so the code is fetched unasked. */
export function ChatGptSignIn({ brain, className, primary = false, auto = false }: { brain: BrainStatus; className?: string; primary?: boolean; auto?: boolean }) {
  const qc = useQueryClient()
  const signedOut = brain.id === 'chatgpt' && brain.state === 'signed_out'
  const login = useQuery({
    queryKey: keys.chatgptLogin,
    queryFn: api.chatgptLogin,
    enabled: signedOut,
    staleTime: 0,
    // brains.changed (SSE) refreshes this too; polling covers a dropped stream
    refetchInterval: (q) => (q.state.data ? POLL_MS : false),
  })
  // Set when a code ran out (or the sign-in failed) without signing in: offer a new one.
  const [ended, setEnded] = useState(false)
  const start = useMutation({
    mutationFn: api.startChatgptLogin,
    onSuccess: (l) => {
      setEnded(false)
      qc.setQueryData(keys.chatgptLogin, l)
    },
  })
  const pending = signedOut ? (login.data ?? null) : null

  // While a code is out, keep the brain status fresh so the card flips to "Ready" on its own.
  useEffect(() => {
    if (!pending) return
    const t = setInterval(() => {
      void qc.invalidateQueries({ queryKey: keys.brains })
      void qc.invalidateQueries({ queryKey: keys.setup })
    }, POLL_MS)
    return () => clearInterval(t)
  }, [pending, qc])

  // When the code goes away, ask the server how it ended: signed in (toast) or ran out.
  const hadCode = useRef(false)
  useEffect(() => {
    if (pending) {
      hadCode.current = true
      return
    }
    if (!hadCode.current) return
    hadCode.current = false
    let live = true
    api
      .brains()
      .then((list) => {
        qc.setQueryData(keys.brains, list)
        void qc.invalidateQueries({ queryKey: keys.setup })
        const state = list.find((b) => b.id === 'chatgpt')?.state
        if (state === 'ready') {
          if (!auto) toast.success('ChatGPT is signed in.')
        } else if (state === 'signed_out' && live) setEnded(true)
      })
      .catch(() => live && auto && setEnded(true))
    return () => {
      live = false
    }
  }, [pending, qc, auto])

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

  if (!signedOut) return null

  // fetched unasked: the code's place is there already
  const fetching = auto && !pending && !ended && !start.isError
  if (!pending && !fetching) {
    return (
      <div className={cn('flex flex-wrap items-center gap-x-3 gap-y-2', className)}>
        <Button variant={primary ? 'primary' : 'outline'} size={primary ? 'md' : 'sm'} loading={start.isPending} onClick={() => start.mutate()}>
          {ended ? 'Get a new code' : 'Sign in to ChatGPT'}
        </Button>
        {ended ? <span className="text-[13px] text-muted-foreground">The last code ran out before sign-in finished.</span> : null}
      </div>
    )
  }

  return (
    <div className={cn('flex w-full max-w-sm flex-col gap-3', className)}>
      <div className="flex items-center justify-between gap-2 rounded-xl border bg-card py-2.5 pr-2.5 pl-4">
        <code aria-label="Sign-in code" className="flex h-8 items-center font-mono text-[24px] leading-none font-semibold tracking-[0.12em] text-foreground select-all">
          {pending ? pending.code : <Spinner className="size-5" />}
        </code>
        {pending ? <CopyButton what="code" text={pending.code} /> : null}
      </div>
      {pending ? (
        <a href={pending.url} target="_blank" rel="noopener noreferrer" className={buttonVariants({ variant: 'primary', size: auto ? 'lg' : 'md' })}>
          <span className="truncate">Enter it at {hostOf(pending.url)}</span>
          <ExternalLink />
        </a>
      ) : (
        <Button size="lg" disabled>
          Enter it at ChatGPT
        </Button>
      )}
      {auto ? null : (
        <p className="flex items-center justify-center gap-2 text-[13px] text-muted-foreground">
          <Spinner className="size-3.5" />
          Waiting for you to sign in
        </p>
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
