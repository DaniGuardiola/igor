// How a Matrix account is doing, in a word, and the one thing that puts it right.
import { useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { toast } from 'sonner'
import type { MatrixAccount } from '@shared/types'
import { ConnectDialog, ConnectMatrix } from '@web/components/setup/connect-screen'
import { Button } from '@web/components/ui/button'
import { Pill, type Tone } from '@web/components/ui/pill'
import { api, humanError } from '@web/lib/api'
import { keys } from '@web/lib/queries'

type State = MatrixAccount['state']

const WORD: Partial<Record<State, [Tone, string]>> = {
  connected: ['success', 'Connected'],
  waiting: ['warning', 'Waiting for you'],
  left: ['neutral', 'You left'],
  signed_out: ['warning', 'Signed out'],
  error: ['danger', 'Not working'],
}

/** nothing for one that no assistant uses */
export function MatrixPill({ state, className }: { state: State; className?: string }) {
  const word = WORD[state]
  return word ? (
    <Pill tone={word[0]} dot className={className}>
      {word[1]}
    </Pill>
  ) : null
}

/** there's something to press */
export const fixable = (state: State) => state === 'left' || state === 'signed_out'

export function MatrixFix({ id, state }: { id: string; state: State }) {
  const qc = useQueryClient()
  const [busy, setBusy] = useState(false)
  const [open, setOpen] = useState(false)
  const invite = async () => {
    setBusy(true)
    try {
      await api.inviteFromMatrix(id)
      void qc.invalidateQueries({ queryKey: keys.matrixAccounts })
      void qc.invalidateQueries({ queryKey: keys.agents })
    } catch (e) {
      toast.error(humanError(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <>
      {fixable(state) ? (
        <Button variant="outline" size="sm" loading={busy} onClick={() => (state === 'left' ? void invite() : setOpen(true))}>
          {state === 'left' ? 'Invite me again' : 'Sign in again'}
        </Button>
      ) : null}
      {/* it stays until it said that it worked */}
      {open ? (
        <ConnectDialog what="matrix" title="Matrix" onClose={() => setOpen(false)}>
          <ConnectMatrix again={id} onDone={() => setOpen(false)} />
        </ConnectDialog>
      ) : null}
    </>
  )
}
