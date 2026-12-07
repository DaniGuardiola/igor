// Instead of a page that broke. The rest of the app around it stays.
import { useRouter, type ErrorComponentProps } from '@tanstack/react-router'
import { useEffect, useState } from 'react'
import { isMissingPart, mayReload } from '@web/lib/stale'
import { Button } from '../ui/button'
import { Spinner } from '../ui/spinner'
import { Logo } from './logo'

const storage = () => {
  try {
    return sessionStorage
  } catch {
    return null
  }
}

export function PageError({ error, reset }: ErrorComponentProps) {
  const router = useRouter()
  const [reloads] = useState(() => isMissingPart(error) && mayReload(storage()))
  useEffect(() => {
    if (reloads) location.reload()
  }, [reloads])
  if (reloads)
    return (
      <div className="flex min-h-dvh flex-1 items-center justify-center text-muted-foreground">
        <Spinner />
      </div>
    )
  return (
    <div role="alert" className="below-lights flex min-h-0 flex-1 flex-col items-center justify-center gap-4 overflow-y-auto bg-background px-6 py-16 text-center">
      <Logo className="size-12" />
      <div>
        <h1 className="text-[20px] font-semibold tracking-tight">This page didn’t work</h1>
        <p className="mt-1 max-w-sm text-[14.5px] text-muted-foreground">Something went wrong while showing it. Your assistants aren’t affected.</p>
      </div>
      <div className="flex gap-2">
        <Button onClick={() => location.reload()}>Reload</Button>
        <Button
          variant="outline"
          onClick={() => {
            reset()
            void router.navigate({ to: '/', ignoreBlocker: true })
          }}
        >
          Go to the start
        </Button>
      </div>
      <details className="max-w-full text-[13px] text-muted-foreground">
        <summary className="cursor-pointer">Details</summary>
        <pre className="mt-2 max-h-60 max-w-[min(640px,85vw)] overflow-auto rounded-xl bg-muted p-3 text-left text-[12px] whitespace-pre-wrap select-text">
          {error instanceof Error ? error.stack || error.message : String(error)}
        </pre>
      </details>
    </div>
  )
}
