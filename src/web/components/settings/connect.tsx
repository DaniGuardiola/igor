// What settings connects, each in a dialog: a provider, or a Matrix account.
import { useQueryClient } from '@tanstack/react-query'
import { useState, type ReactNode } from 'react'
import type { BrainStatus, MatrixAccount } from '@shared/types'
import { isConnected } from '@client/brains'
import { keys, useBrains } from '@client/queries'
import { ProviderDialog } from '@web/components/setup/connect-provider'
import { ConnectDialog, ConnectMatrix } from '@web/components/setup/connect-screen'

interface Asked {
  id: BrainStatus['id']
  again: boolean
  onConnected?: () => void
}

/** `onConnected`: when it's connected, and only then. `software`: the dialog also shows what it runs (Settings → Providers). */
export function useProviderDialog({ software = false }: { software?: boolean } = {}): [dialog: ReactNode, open: (b: BrainStatus, more?: { again?: boolean; onConnected?: () => void }) => void] {
  const qc = useQueryClient()
  const brains = useBrains().data
  const [asked, setAsked] = useState<Asked | null>(null)
  const brain = brains?.find((b) => b.id === asked?.id)
  const close = () => {
    const now = qc.getQueryData<BrainStatus[]>(keys.brains)?.find((b) => b.id === asked?.id)
    if (now && isConnected(now)) asked?.onConnected?.()
    setAsked(null)
  }
  return [
    asked && brain ? <ProviderDialog brain={brain} again={asked.again} software={software} onClose={close} /> : null,
    (b, { again = false, onConnected } = {}) => setAsked({ id: b.id, again, onConnected }),
  ]
}

/** `name`: the assistant's it's for. `onAdded`: there's a new account (also when the dialog is closed before it says so) */
export function useMatrixDialog(name?: string, onAdded?: (a: MatrixAccount) => void): [dialog: ReactNode, open: (again?: string) => void] {
  const [asked, setAsked] = useState<{ again?: string } | null>(null)
  const close = () => setAsked(null)
  return [
    asked ? (
      <ConnectDialog what="matrix" title="Matrix" onClose={close}>
        <ConnectMatrix again={asked.again} name={name} onAdded={asked.again ? undefined : onAdded} onDone={close} />
      </ConnectDialog>
    ) : null,
    (again) => setAsked({ again }),
  ]
}
