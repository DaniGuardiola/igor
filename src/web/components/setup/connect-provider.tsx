import type { BrainStatus } from '@shared/types'
import { Dialog } from '@web/components/ui/dialog'
import { ConnectProvider, stopSignIn } from '@screens/connect/provider'

/** Signing in to a provider, in a dialog. It closes when it's done. */
export function ProviderDialog({ brain, again, onClose }: { brain: BrainStatus; again?: boolean; onClose: () => void }) {
  const close = () => {
    stopSignIn(brain.id)
    onClose()
  }
  return (
    <Dialog open steady hideTitle title={brain.name} onOpenChange={(o) => !o && close()}>
      <div className="pt-8 pb-4">
        <ConnectProvider brain={brain} again={again} onDone={close} />
      </div>
    </Dialog>
  )
}
