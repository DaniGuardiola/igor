// Connecting something in a dialog, and what a page needs to do it itself.
import { useState, type ComponentProps, type ReactNode } from 'react'
import { ConnectApp, stopConnecting } from '@screens/connect/app'
import { Typing } from '@screens/connect/flow'
import { ConnectMatrix as Matrix } from '@screens/connect/matrix'
import type { ConnectorInfo, PluginInfo } from '@shared/types'
import { Dialog } from '@web/components/ui/dialog'

export { ConnectApp, stopConnecting }
export { Connected, Emblem, IconTile, Moment } from '@screens/connect/parts'

export const ConnectMatrix = (props: Omit<ComponentProps<typeof Matrix>, 'origin'>) => <Matrix origin={location.origin} {...props} />

/** It closes when it's done. */
export function ConnectDialog({ what, title, children, onClose }: { what: string; title: string; children: ReactNode; onClose: () => void }) {
  const [typed, setTyped] = useState(false)
  return (
    <Dialog
      open
      steady
      filled={typed}
      hideTitle
      title={title}
      onOpenChange={(o) => {
        if (o) return
        stopConnecting(what)
        onClose()
      }}
    >
      <div className="pt-8 pb-4">
        <Typing value={setTyped}>{children}</Typing>
      </div>
    </Dialog>
  )
}

export const ConnectAppDialog = ({ app, again, onClose }: { app: ConnectorInfo | PluginInfo; again?: boolean; onClose: () => void }) => (
  <ConnectDialog what={app.id} title={app.name} onClose={onClose}>
    <ConnectApp app={app} again={again} onDone={onClose} />
  </ConnectDialog>
)
