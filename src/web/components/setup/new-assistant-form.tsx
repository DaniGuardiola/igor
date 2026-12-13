// A new assistant: a face, a name, what it's for, and whose models it thinks with when there's a choice. Then it's there, and
// says hello in its chat.
import { useQueryClient } from '@tanstack/react-query'
import { useNavigate, useRouter } from '@tanstack/react-router'
import { useEffect, useState, type FormEvent } from 'react'
import { toast } from 'sonner'
import type { Agent, BrainId, BrainStatus } from '@shared/types'
import { AvatarPicker } from '@web/components/avatar-picker'
import { BrainLogo } from '@web/components/status'
import type { IconType } from '@web/components/ui'
import { Button } from '@web/components/ui/button'
import { Input } from '@web/components/ui/input'
import { Segmented } from '@web/components/ui/segmented'
import { api, humanError } from '@client/api'
import { keys } from '@client/queries'
import { BigInput, Next, StepTitle } from './step-frame'

export interface NewAssistant {
  name: string
  job: string
  picture: string | null
  brain: BrainId | null
}
const LOGOS: Record<BrainId, IconType> = {
  claude: (look) => <BrainLogo id="claude" {...look} />,
  chatgpt: (look) => <BrainLogo id="chatgpt" {...look} />,
}
export const BLANK: NewAssistant = { name: '', job: '', picture: null, brain: null }

interface FormProps {
  /** it gets the Matrix account that was connected on the way here */
  first?: boolean
  /** the connected ones, at least one */
  brains: BrainStatus[]
  value: NewAssistant
  onChange: (a: NewAssistant) => void
}

export function NewAssistantForm({ first = false, brains, value, onChange }: FormProps) {
  const qc = useQueryClient()
  const navigate = useNavigate()
  const router = useRouter()
  const { name, job, picture } = value
  const brain = brains.find((b) => b.id === value.brain) ?? brains[0]!
  const [making, setMaking] = useState(false)
  useEffect(() => void router.preloadRoute({ to: '/a/$slug', params: { slug: '-' } }), [router])
  const submit = async (e: FormEvent) => {
    e.preventDefault()
    if (!name.trim() || making) return
    setMaking(true)
    try {
      // also after a reload onto this step; with several, Settings says which
      const ready = first ? (await qc.fetchQuery({ queryKey: keys.matrixAccounts, queryFn: api.matrixAccounts })).filter((a) => a.state === 'ready') : []
      const matrix = ready.length === 1 ? ready[0] : undefined
      const agent = await api.createAgent({ name: name.trim(), description: job.trim(), instructions: '', brain: brain.id, avatar: picture, hello: true, ...(matrix && { matrixBotId: matrix.id }) })
      // before the refetch lands, or the first run starts over
      qc.setQueryData(keys.agents, (list: Agent[] | undefined) => [...(list ?? []).filter((a) => a.id !== agent.id), agent])
      void qc.invalidateQueries({ queryKey: keys.setup })
      void navigate({ to: '/a/$slug', params: { slug: agent.slug }, replace: true, viewTransition: true })
    } catch (err) {
      toast.error(humanError(err))
      setMaking(false)
    }
  }
  return (
    <form onSubmit={submit}>
      <StepTitle>{first ? 'Your first assistant' : 'New assistant'}</StepTitle>
      <div className="mt-8 flex justify-center">
        <AvatarPicker name={name} value={picture} onChange={(p) => onChange({ ...value, picture: p })} size={88} className={making ? 'face' : undefined} />
      </div>
      <BigInput autoFocus value={name} onChange={(e) => onChange({ ...value, name: e.target.value })} aria-label="Their name" placeholder="Name" autoComplete="off" className="mt-5" />
      <Input
        value={job}
        onChange={(e) => onChange({ ...value, job: e.target.value })}
        aria-label="What they’re for"
        placeholder="What for? (optional)"
        autoComplete="off"
        maxLength={300}
        className="mx-auto mt-3 block max-w-xs text-center"
      />
      {brains.length > 1 ? (
        <div className="mt-4 flex justify-center">
          <Segmented label="Provider" value={brain.id} onChange={(id) => onChange({ ...value, brain: id })} options={brains.map((b) => ({ value: b.id, label: b.name, icon: LOGOS[b.id] }))} />
        </div>
      ) : null}
      <Next>
        <Button type="submit" size="lg" className="max-w-full min-w-40" loading={making} disabled={!name.trim()}>
          <span className="truncate">{name.trim() ? `Meet ${name.trim()}` : 'Meet them'}</span>
        </Button>
      </Next>
    </form>
  )
}
