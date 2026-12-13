// Settings → You: what the assistants know about their person. "About you" is a note they write in, too.
import { useState } from 'react'
import type { OwnerProfile } from '@shared/types'
import { browserTimezone } from '@client/format'
import { useProfile, useSaveProfile, useTimezones } from '@client/queries'
import { both, theirsIn, useTyped } from '@client/typed'
import { humanError } from '@client/api'
import { Choose, Input, LoadError, SaveBar, Section, Skeleton, TextArea } from '@ui'
import { Theirs } from '../theirs'

export function You() {
  const profile = useProfile()
  if (profile.data === undefined)
    return profile.error ? <LoadError text={humanError(profile.error)} onRetry={() => void profile.refetch()} loading={profile.isFetching} /> : <Skeleton className="mt-4 h-64 rounded-2xl" />
  return <Fields profile={profile.data} />
}

function Fields({ profile }: { profile: OwnerProfile | null }) {
  const save = useSaveProfile()
  const name = useTyped(profile?.name ?? '')
  const about = useTyped(profile?.about ?? '')
  // there's nothing to keep it with before the first name
  const [picked, setPicked] = useState(browserTimezone)
  const [theirs, setTheirs] = useState<string | null>(null)
  const timezone = profile ? (save.isPending && save.variables.timezone) || profile.timezone : picked

  const timezones = useTimezones(timezone)

  const store = async (text: string, was: string) => {
    try {
      await save.mutateAsync({ name: name.text.trim(), timezone, ...(about.dirty && { about: text, aboutWas: was }) })
      setTheirs(null)
      name.saved(name.text)
      if (text === about.text) about.saved(text)
      else about.drop()
    } catch (e) {
      setTheirs(theirsIn(e))
    }
  }
  return (
    <>
      <Section title="Name">
        <Input value={name.text} onChange={(v) => name.set(v.slice(0, 60))} label="Name" />
      </Section>
      <Section title="Timezone">
        <Choose
          value={timezone}
          onChange={(tz) => (profile ? save.mutate({ name: profile.name, timezone: tz }) : setPicked(tz))}
          options={timezones.map((tz) => ({ value: tz, label: tz.replaceAll('_', ' ').replaceAll('/', ' / ') }))}
          label="Timezone"
        />
      </Section>
      <Section title="About you">
        {theirs === null ? null : <Theirs text={theirs} />}
        <TextArea value={about.text} onChange={about.set} label="About you" placeholder="Where you live, what you do, how you like to be spoken to" className="min-h-48" />
      </Section>
      <SaveBar
        show={name.dirty || about.dirty}
        saving={save.isPending}
        disabled={!name.text.trim()}
        onSave={() => void store(about.text, theirs ?? about.was)}
        onBoth={theirs === null ? undefined : () => void store(both(about.was, theirs, about.text), theirs)}
        onDiscard={() => {
          name.drop()
          about.drop()
          setTheirs(null)
        }}
      />
    </>
  )
}
