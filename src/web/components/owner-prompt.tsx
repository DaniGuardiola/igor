// Asks for the owner's name once when assistants already exist but no profile was saved (onboarding
// only runs when there are no assistants). Dismissing it waits until the next visit.
import { useState } from 'react'
import { useRouterState } from '@tanstack/react-router'
import { toast } from 'sonner'
import { TimezoneField } from '@web/components/timezone-field'
import { Button } from '@web/components/ui/button'
import { Dialog } from '@web/components/ui/dialog'
import { Hint, Input, Label } from '@web/components/ui/input'
import { useSaveProfile, useSetup } from '@web/lib/queries'
import { browserTimezone } from '@web/lib/utils'

let dismissedThisVisit = false

export function OwnerPrompt() {
  const setup = useSetup()
  const pathname = useRouterState({ select: (s) => s.location.pathname })
  const [dismissed, setDismissed] = useState(dismissedThisVisit)
  const want = !!setup.data && setup.data.hasAgents && !setup.data.owner && !dismissed && !pathname.startsWith('/settings')
  if (!want) return null
  return (
    <OwnerDialog
      onClose={() => {
        dismissedThisVisit = true
        setDismissed(true)
      }}
    />
  )
}

function OwnerDialog({ onClose }: { onClose: () => void }) {
  const save = useSaveProfile()
  const [name, setName] = useState('')
  const [timezone, setTimezone] = useState(browserTimezone)
  const submit = () => {
    if (!name.trim()) return
    save.mutate({ name: name.trim(), timezone }, { onSuccess: () => toast.success('Saved') })
  }
  return (
    <Dialog
      open
      onOpenChange={(o) => (o ? undefined : onClose())}
      title="What's your name?"
      description="Your assistants will use it when they talk to you. You can change it later in Settings."
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Not now
          </Button>
          <Button type="submit" form="owner-prompt" loading={save.isPending} disabled={!name.trim()}>
            Save
          </Button>
        </>
      }
    >
      <form
        id="owner-prompt"
        className="space-y-4 pb-1"
        onSubmit={(e) => {
          e.preventDefault()
          submit()
        }}
      >
        <div>
          <Label htmlFor="owner-prompt-name">Name</Label>
          <Input
            id="owner-prompt-name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            autoComplete="given-name"
            maxLength={60}
            autoFocus
          />
        </div>
        <div>
          <TimezoneField value={timezone} onChange={setTimezone} subtle />
          <Hint>Reminders and schedules use this timezone.</Hint>
        </div>
      </form>
    </Dialog>
  )
}
