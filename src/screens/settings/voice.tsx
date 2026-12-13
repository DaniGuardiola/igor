// Settings → Voice notes: the key for the service that turns them into text. igor never shows it again.
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { api, humanError } from '@client/api'
import { keys, useVoiceNotes } from '@client/queries'
import { Button, Input, LoadError, openWeb, SaveBar, Section, Skeleton, Text, View } from '@ui'
import { ExternalLink } from '@ui/icons'

const KEYS = 'https://console.groq.com/keys'

export function VoiceNotes() {
  const voice = useVoiceNotes()
  const qc = useQueryClient()
  const [key, setKey] = useState('')
  const save = useMutation({
    mutationFn: api.setVoiceKey,
    // said beside the field
    onError: () => {},
    onSuccess: (now) => {
      qc.setQueryData(keys.voiceNotes, now)
      setKey('')
    },
  })
  if (!voice.data) return voice.error ? <LoadError text={humanError(voice.error)} onRetry={() => void voice.refetch()} loading={voice.isFetching} /> : <Skeleton className="mt-4 h-28 rounded-2xl" />
  const { isSetUp } = voice.data
  const submit = () => {
    if (key.trim()) save.mutate(key.trim())
  }
  return (
    <>
      <Section title="Groq key">
        <Input
          value={key}
          onChange={(v) => {
            setKey(v)
            save.reset()
          }}
          label="Groq key"
          placeholder={isSetUp ? '••••••••••••••••' : 'gsk_…'}
          secret
          kind="code"
          onSubmit={submit}
        />
        {save.error ? (
          <View role="status" className="mt-2">
            <Text className="text-[13.5px] text-destructive">{humanError(save.error)}</Text>
          </View>
        ) : null}
        <View className="mt-3 flex-row flex-wrap items-center gap-2">
          <Button variant="outline" size="sm" icon={ExternalLink} onPress={() => openWeb(KEYS)}>
            Get a key
          </Button>
          {isSetUp ? (
            <Button variant="ghost" size="sm" loading={save.isPending && !save.variables} onPress={() => save.mutate('')}>
              Turn off
            </Button>
          ) : null}
        </View>
      </Section>
      <SaveBar show={!!key.trim()} saving={save.isPending} onSave={submit} onDiscard={() => setKey('')} />
    </>
  )
}
