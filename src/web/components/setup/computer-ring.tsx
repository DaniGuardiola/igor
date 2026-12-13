// The computer's first start, small, while something else is being done. Nothing when it's there.
import { RotateCcw } from 'lucide-react'
import { SetupRing } from '@web/components/computer/computer-setup'
import { computerTitle, setupWords, useComputerSetup, useStartComputer } from '@client/computer'
import { Button } from '@web/components/ui/button'
import { Tooltip } from '@web/components/ui/tooltip'

/** `quiet`: what went wrong is on the page already */
export function ComputerRing({ quiet }: { quiet: boolean }) {
  const c = useComputerSetup()
  const { start, starting } = useStartComputer()
  if (!c || c.state === 'running') return null
  if (c.state !== 'starting' && !starting)
    return quiet ? null : (
      <Button variant="quiet" size="icon" aria-label={`${computerTitle(c)}. ${c.failed ? 'Try again' : 'Start it'}`} onClick={start}>
        <RotateCcw className="text-warning" />
      </Button>
    )
  return (
    <Tooltip label={`Setting up the computer · ${setupWords(c.setup)}`} side="bottom">
      <span className="flex size-9 items-center justify-center">
        <SetupRing setup={c.setup} size={21} width={2.5} />
      </span>
    </Tooltip>
  )
}
