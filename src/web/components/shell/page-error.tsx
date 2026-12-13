// Instead of a page that broke. The rest of the app around it stays.
import { useRouter, type ErrorComponentProps } from '@tanstack/react-router'
import { useEffect, useState } from 'react'
import { ApiError, request } from '@client/api'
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

export function PageError(props: ErrorComponentProps) {
  const [broken, setBroken] = useState(() => !isMissingPart(props.error))
  return broken ? <Broken {...props} /> : <Missing setBroken={setBroken} />
}

/** A part of the app isn't there: igor was updated, or can't be reached. Either way, loading it again once igor answers brings it. */
function Missing({ setBroken }: { setBroken: (broken: boolean) => void }) {
  const [isAway, setIsAway] = useState(false)
  useEffect(() => {
    let next: ReturnType<typeof setTimeout>
    let left = false
    const look = async () => {
      // signed out, loading the page again brings the sign-in
      const away = await request('/api/health').then(
        () => false,
        (e) => !(e instanceof ApiError && e.status === 401),
      )
      if (left) return
      if (away) {
        setIsAway(true)
        next = setTimeout(look, 2_000)
      } else if (mayReload(storage())) location.reload()
      else setBroken(true)
    }
    void look()
    return () => {
      left = true
      clearTimeout(next)
    }
  }, [setBroken])
  return (
    <div role="status" className="flex min-h-0 flex-1 items-center justify-center py-16 text-[14px] text-muted-foreground">
      {isAway ? 'Can’t reach igor' : <Spinner />}
    </div>
  )
}

function Broken({ error, reset }: ErrorComponentProps) {
  const router = useRouter()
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
