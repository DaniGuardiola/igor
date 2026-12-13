// igor's computer while it isn't running: set up or started (a first time takes minutes), off, or why it couldn't start.
import { useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import type { ComputerSetup, ComputerStatus } from '@shared/types'
import { api, humanError } from './api'
import { host } from './host'
import { keys, useComputer } from './queries'

/** polls while the computer isn't running; the events cover the rest */
export function useComputerSetup() {
  const first = useComputer()
  const pending = !!first.data && first.data.state !== 'running'
  const c = useComputer(pending ? 2_500 : undefined)
  return c.data
}

/** its state as a title, the same words everywhere */
export const computerTitle = (c: ComputerStatus | undefined) => (c?.state === 'starting' ? 'Setting up the computer' : c?.failed ? 'The computer couldn’t start' : 'The computer is off')

const timeLeft = (seconds: number) => {
  const min = Math.ceil(seconds / 60)
  return seconds < 60 ? 'less than a minute left' : min < 90 ? `${min} min left` : `${Math.round(min / 60)} h left`
}

/** "1.1 of 2.4 GB · 4 min left" */
export function setupWords(s: ComputerSetup | null | undefined): string {
  if (s?.step === 'download') return [s.progress ?? 'Downloading it', s.secondsLeft == null ? null : timeLeft(s.secondsLeft)].filter(Boolean).join(' · ')
  if (s?.step === 'build') return ['Building it', s.progress].filter(Boolean).join(' · ')
  return s?.step === 'test' ? 'Checking it' : 'Starting'
}

/** Starts the computer. It answers once that has been going for a while. */
export function useStartComputer() {
  const qc = useQueryClient()
  const [starting, setStarting] = useState(false)
  const start = async () => {
    setStarting(true)
    try {
      qc.setQueryData(keys.computer, await api.startComputer())
      for (const queryKey of [keys.brains, keys.computerHealth, keys.fileRoots]) void qc.invalidateQueries({ queryKey })
    } catch (e) {
      host.error(humanError(e))
    } finally {
      setStarting(false)
    }
  }
  return { start: () => void start(), starting }
}
