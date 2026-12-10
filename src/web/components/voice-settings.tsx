// Settings → Voice notes: the key for the service that turns them into text. igor never shows it again.
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { toast } from 'sonner'
import { Button } from '@web/components/ui/button'
import { Hint, Label, SecretInput } from '@web/components/ui/input'
import { Section, Skeleton } from '@web/components/ui/misc'
import { api, humanError } from '@web/lib/api'
import { keys, useMachine, useVoiceNotes } from '@web/lib/queries'
import { useUnsaved } from '@web/lib/unsaved'

export function VoiceSection() {
  const voice = useVoiceNotes()
  return (
    <Section id="voice" title="Voice notes" description="Speak instead of typing, here or on Matrix. Groq turns the recording into text.">
      {voice.data ? <KeyForm isSetUp={voice.data.isSetUp} /> : voice.error ? <p className="text-[14px] text-muted-foreground">{humanError(voice.error)}</p> : <Skeleton className="h-28 rounded-2xl" />}
    </Section>
  )
}

function KeyForm({ isSetUp }: { isSetUp: boolean }) {
  const machine = useMachine()
  const qc = useQueryClient()
  const [key, setKey] = useState('')
  useUnsaved(!!key)
  const save = useMutation({
    mutationFn: api.setVoiceKey,
    // said beside the field
    onError: () => {},
    onSuccess: (now) => {
      qc.setQueryData(keys.voiceNotes, now)
      setKey('')
      toast.success(now.isSetUp ? 'Voice notes are set up' : 'Voice notes are off')
    },
  })
  return (
    <form
      className="rounded-2xl border bg-card p-4 shadow-soft sm:p-5"
      onSubmit={(e) => {
        e.preventDefault()
        if (key.trim()) save.mutate(key)
      }}
    >
      <Label htmlFor="voice-key">Groq key</Label>
      <div className="flex gap-2">
        <div className="min-w-0 flex-1">
          <SecretInput
            id="voice-key"
            label="the key"
            value={key}
            onChange={(e) => {
              setKey(e.target.value)
              save.reset()
            }}
            placeholder={isSetUp ? 'Saved. A new one takes its place' : 'gsk_…'}
            autoComplete="off"
            spellCheck={false}
            aria-invalid={!!save.error || undefined}
            aria-describedby="voice-key-hint"
          />
        </div>
        <Button type="submit" variant="outline" className="h-11" loading={save.isPending && !!save.variables} disabled={!key.trim() || save.isPending}>
          Save
        </Button>
      </div>
      {save.error ? (
        <p role="alert" id="voice-key-hint" className="mt-1.5 text-[13px] text-destructive">
          {humanError(save.error)}
        </p>
      ) : (
        <Hint id="voice-key-hint">
          {isSetUp ? (
            <>
              Voice notes work.{' '}
              <button type="button" className="underline underline-offset-2 hover:text-foreground" disabled={save.isPending} onClick={() => save.mutate('')}>
                Turn them off
              </button>
            </>
          ) : (
            <>
              Make one at{' '}
              <a href="https://console.groq.com/keys" target="_blank" rel="noopener" className="underline underline-offset-2 hover:text-foreground">
                console.groq.com
              </a>
              , which is free, and paste it here. It stays on {machine}.
            </>
          )}
        </Hint>
      )}
    </form>
  )
}
