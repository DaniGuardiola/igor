// The one thing that puts a Matrix account right that an assistant uses.
import { useMutation, useQueryClient } from '@tanstack/react-query'
import type { MatrixAccount } from '@shared/types'
import { api } from '@client/api'
import { keys } from '@client/queries'
import { Button } from '@ui'

type State = MatrixAccount['state']

/** what's wrong with it, or still to do; null: nothing */
export const matrixTrouble = ({ state, detail }: { state: State; detail: string | null }) =>
  state === 'connected' || state === 'ready' ? null : (detail ?? { waiting: 'Waiting for you', left: 'You left', signed_out: 'Signed out', error: 'Not working', off: 'Off' }[state])

/** nothing when there's nothing to press */
export function MatrixFix({ id, state, onSignIn }: { id: string; state: State; onSignIn: () => void }) {
  const qc = useQueryClient()
  const invite = useMutation({
    mutationFn: () => api.inviteFromMatrix(id),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: keys.matrixAccounts })
      void qc.invalidateQueries({ queryKey: ['agent'] })
    },
  })
  if (state !== 'left' && state !== 'signed_out') return null
  return (
    <Button variant="outline" size="sm" loading={invite.isPending} onPress={() => (state === 'left' ? invite.mutate() : onSignIn())}>
      {state === 'left' ? 'Invite me' : 'Sign in'}
    </Button>
  )
}
