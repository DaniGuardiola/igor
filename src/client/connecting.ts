// Connecting something: igor's server does it, this starts it, answers it and watches it. An app and Matrix go step by step
// (FlowStep); a provider is one page (web/components/setup/connect-provider.tsx).
import { useQuery, useQueryClient, type QueryKey } from '@tanstack/react-query'
import { useEffect, useRef, useState } from 'react'
import type { ConnectorDetail, FlowStep } from '@shared/types'
import { api, humanError } from './api'
import { host } from './host'
import { keys, storeConnector, useConnector } from './queries'

export interface FlowHandlers {
  /** false: it didn't get there, or it was too late */
  onAnswer: (n: number, values: Record<string, string>) => Promise<boolean>
  onAct: (n: number) => Promise<boolean>
  onRetry: () => void
}

export interface Connecting extends FlowHandlers {
  /** null: it's being started, or it got to the end */
  step: FlowStep | null
  /** it got to the end while this was watching */
  done: boolean
}

interface Started {
  /** igor answered: what it says from now on is about this one, not one from before */
  going: boolean
  /** why it didn't start */
  error: string | null
}

/** `on`: it's wanted, so it's started (one that's under way goes on) */
export function useStart(start: () => Promise<unknown>, on = true): Started & { again: () => void } {
  const [state, setState] = useState<Started>({ going: false, error: null })
  const again = async () => {
    setState({ going: false, error: null })
    try {
      await start()
      setState({ going: true, error: null })
    } catch (e) {
      setState({ going: false, error: humanError(e) })
    }
  }
  const asked = useRef(false)
  useEffect(() => {
    if (!on || asked.current) return
    asked.current = true
    void again()
  })
  return { ...state, again: () => void again() }
}

/** a step of igor's that takes less isn't shown: it would only flash */
const SHORT = 300

export interface Shown {
  step: FlowStep | null
  /** an answer is being looked at */
  checking: boolean
}

/**
 * What's on the screen, after what was there. While an answer is looked at the question stays, so nothing jumps when it comes back
 * with what was wrong; `late`: what igor is doing takes long enough to say what it is.
 */
export function stepToShow(was: FlowStep | null, now: FlowStep | null, late: boolean): Shown {
  const asked = was?.kind === 'ask'
  if (now?.kind !== 'working' || was?.kind === 'working' || (late && !(asked && was.title === now.title))) return { step: now, checking: false }
  return { step: was, checking: asked }
}

export function useStepToShow(now: FlowStep | null): Shown {
  const doing = now?.kind === 'working' ? now.title : null
  const [late, setLate] = useState<string | null>(null)
  const [was, setWas] = useState<FlowStep | null>(null)
  useEffect(() => {
    if (!doing) return
    const t = setTimeout(() => setLate(doing), SHORT)
    return () => {
      clearTimeout(t)
      setLate(null)
    }
  }, [doing])
  const shown = stepToShow(was, now, late === doing)
  if (shown.step !== was) setWas(shown.step)
  return shown
}

const failed = (title: string): FlowStep => ({ n: 0, kind: 'failed', title, detail: null, progress: null, action: null, fields: [], choices: [], error: null })

/** `finished`: if it's over, that's because it worked */
export function whereItIs(s: Started, step: FlowStep | null, finished: boolean): Pick<Connecting, 'step' | 'done'> {
  if (s.error) return { step: failed(s.error), done: false }
  if (!s.going || step) return { step: s.going ? step : null, done: false }
  // igor started anew meanwhile, or somebody stopped it in another window
  return finished ? { step: null, done: true } : { step: failed('That was interrupted'), done: false }
}

/** Keeps an answer. What's on its way may be older or newer than that, so it's asked again. */
function useKeep(key: QueryKey) {
  const qc = useQueryClient()
  return async <T>(p: Promise<T>, store: (v: T) => void) => {
    const v = await p
    await qc.cancelQueries({ queryKey: key })
    store(v)
    void qc.invalidateQueries({ queryKey: key })
  }
}

/** What was pressed failed to reach igor, or was too late: said, and the screen shows what's true now. */
const tell = (p: Promise<unknown>, reload: () => unknown): Promise<boolean> =>
  p.then(
    () => true,
    (e) => {
      host.error(humanError(e))
      reload()
      return false
    },
  )

export function useConnectApp(id: string, on: boolean): { c: ConnectorDetail | undefined; connecting: Connecting } {
  const qc = useQueryClient()
  const { data: c, refetch } = useConnector(id)
  const keep = useKeep(keys.connector(id))
  const store = (d: ConnectorDetail) => storeConnector(qc, d)
  const start = useStart(() => keep(api.connectConnector(id), store), on)
  return {
    c,
    connecting: {
      ...whereItIs(start, c?.link?.step ?? null, !!c && c.state !== 'disabled' && c.state !== 'needs_setup'),
      onAnswer: (n, values) => tell(keep(api.answerConnect(id, n, values), store), refetch),
      onAct: (n) => tell(keep(api.actConnect(id, n), store), refetch),
      onRetry: start.again,
    },
  }
}

/** `origin`: where this app is. `again`: the account that needs a new sign-in. `name`: the assistant's it's for. */
export function useConnectMatrix(origin: string, o: { again?: string; name?: string }) {
  const qc = useQueryClient()
  const { data, refetch } = useQuery({
    queryKey: keys.matrixSetup,
    queryFn: api.matrixSetup,
    staleTime: 0,
    // steps also arrive as agents.changed; this covers a missed event
    refetchInterval: (x) => (x.state.data?.step && x.state.data.step.kind !== 'failed' ? 3_000 : false),
  })
  const keep = useKeep(keys.matrixSetup)
  const store = (s: Awaited<ReturnType<typeof api.matrixSetup>>) => qc.setQueryData(keys.matrixSetup, s)
  const start = useStart(() => keep(api.startMatrixSetup(origin, o), store))
  // null from its start until it got to the end
  const added = data?.added ?? null
  return {
    added,
    connecting: {
      ...whereItIs(start, data?.step ?? null, !!added),
      onAnswer: (n, values) => tell(keep(api.answerMatrixSetup(n, values), store), refetch),
      onAct: (n) => tell(keep(api.actMatrixSetup(n), store), refetch),
      onRetry: start.again,
    } satisfies Connecting,
  }
}
