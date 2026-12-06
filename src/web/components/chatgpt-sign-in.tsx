// Sign in to ChatGPT from the web app (a phone is enough): igor starts Codex's device sign-in and shows
// the link and one-time code; the brain flips to ready by itself when the owner finishes.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Check, Copy, ExternalLink } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import type { BrainStatus } from '@shared/types'
import { Button, buttonVariants } from '@web/components/ui/button'
import { Spinner } from '@web/components/ui/spinner'
import { api } from '@web/lib/api'
import { keys } from '@web/lib/queries'
import { cn } from '@web/lib/utils'

const POLL_MS = 3_000

/** `primary`: signing in is what this page is for right now */
export function ChatGptSignIn({ brain, className, primary = false }: { brain: BrainStatus; className?: string; primary?: boolean }) {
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
        if (state === 'ready') toast.success('ChatGPT is signed in.')
        else if (state === 'signed_out' && live) setEnded(true)
      })
      .catch(() => {})
    return () => {
      live = false
    }
  }, [pending, qc])

  if (!signedOut) return null

  if (!pending) {
    return (
      <div className={cn('flex flex-wrap items-center gap-x-3 gap-y-2', className)}>
        <Button variant={primary ? 'primary' : 'outline'} size={primary ? 'md' : 'sm'} loading={start.isPending} onClick={() => start.mutate()}>
          {ended ? 'Get a new code' : 'Sign in to ChatGPT'}
        </Button>
        {ended ? <span className="text-[13px] text-muted-foreground">The last code ran out before sign-in finished.</span> : null}
      </div>
    )
  }

  const until = new Date(pending.expiresAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
  return (
    <div className={cn('rounded-xl border bg-background p-4', className)}>
      <ol className="space-y-4">
        <li>
          <p className="text-[13px] text-muted-foreground">1. Open the ChatGPT sign-in page</p>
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
          <p className="text-[13px] text-muted-foreground">2. Enter this code</p>
          <div className="mt-1.5 flex items-center gap-2">
            <code className="font-mono text-[26px] leading-none font-semibold tracking-[0.12em] text-foreground select-all">{pending.code}</code>
            <CopyButton text={pending.code} />
          </div>
        </li>
      </ol>
      <p className="mt-4 flex items-center gap-2 text-[13px] text-muted-foreground">
        <Spinner className="size-3.5" />
        Waiting for you to finish. The code works until {until}.
      </p>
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

function CopyButton({ text }: { text: string }) {
  const [copied, setCopied] = useState(false)
  useEffect(() => {
    if (!copied) return
    const t = setTimeout(() => setCopied(false), 1_500)
    return () => clearTimeout(t)
  }, [copied])
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text)
      setCopied(true)
    } catch {
      toast.error("Couldn't copy. Press and hold the code to select it.")
    }
  }
  return (
    <Button variant="quiet" size="icon-sm" aria-label={copied ? 'Copied' : 'Copy code'} onClick={() => void copy()}>
      {copied ? <Check /> : <Copy />}
    </Button>
  )
}
