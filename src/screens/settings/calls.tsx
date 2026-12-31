// Settings → Calls: talking with an assistant out loud. Off until it's turned on here, because that is a big download.
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { RINGTONES, ringtonePath, type Ringtone } from '@shared/ring'
import type { VoiceStatus } from '@shared/voice'
import { api, apiUrl, humanError } from '@client/api'
import { formatBytes } from '@client/format'
import { keys, useMachine, useVoice } from '@client/queries'
import { Button, Choose, Confirm, Link, LoadError, play, Progress, Section, Skeleton, Text, View } from '@ui'
import { Volume2 } from '@ui/icons'

const ABOUT = 'text-[14px] leading-relaxed text-muted-foreground'

export function Calls() {
  const voice = useVoice()
  const machine = useMachine()
  const qc = useQueryClient()
  const onSuccess = (now: VoiceStatus) => qc.setQueryData(keys.voice, now)
  const turnOn = useMutation({ mutationFn: api.turnOnVoice, onSuccess })
  const turnOff = useMutation({ mutationFn: api.turnOffVoice, onSuccess })
  const language = useMutation({ mutationFn: api.setMultilingual, onSuccess })
  const choose = useMutation({ mutationFn: api.setVoice, onSuccess })
  const listen = useMutation({ mutationFn: (id: string) => play(api.voiceSampleUrl(id)) })
  const ring = useMutation({ mutationFn: api.setRingtone, onSuccess })
  const hear = useMutation({ mutationFn: (id: Ringtone) => play(apiUrl(ringtonePath(id))) })
  const [asks, setAsks] = useState(false)
  if (!voice.data) return voice.error ? <LoadError text={humanError(voice.error)} onRetry={() => void voice.refetch()} loading={voice.isFetching} /> : <Skeleton className="mt-4 h-28 rounded-2xl" />
  const { state, why, done, size, voices } = voice.data

  if (state === 'unsupported')
    return (
      <Section>
        <Text className={ABOUT}>{why}</Text>
      </Section>
    )
  if (state === 'getting')
    return (
      <Section>
        <Progress value={done / size} label="Downloading" />
        <View className="mt-3 flex-row items-center gap-3">
          <Text className="flex-1 text-[13.5px] text-muted-foreground tabular-nums">{`${formatBytes(done)} of ${formatBytes(size)}`}</Text>
          <Button variant="ghost" size="sm" loading={turnOff.isPending} onPress={() => (voice.data.addingLanguage ? language.mutate(false) : turnOff.mutate())}>
            Cancel
          </Button>
        </View>
      </Section>
    )
  if (state === 'off')
    return (
      <Section>
        <Text className={ABOUT}>
          {`Talk with your assistants out loud, in English. What you say becomes text on ${machine}, and their voice is made there, too: no speech service gets it, and no sound is kept. It takes a download of ${formatBytes(size)}, and about 1 GB of memory during a call.`}
        </Text>
        {why ? (
          <View role="status" className="mt-3">
            <Text className="text-[13.5px] text-destructive">{why}</Text>
          </View>
        ) : null}
        <View className="mt-4 flex-row gap-2">
          <Button loading={turnOn.isPending} onPress={() => turnOn.mutate()}>
            {why ? 'Try again' : 'Turn on'}
          </Button>
          {/* or igor tries again by itself, each time it starts */}
          {why ? (
            <Button variant="ghost" loading={turnOff.isPending} onPress={() => turnOff.mutate()}>
              Don’t use calls
            </Button>
          ) : null}
        </View>
      </Section>
    )
  return (
    <>
      <Section>
        <Text className={ABOUT}>To call an assistant, press the button at the end of the empty message box.</Text>
      </Section>
      <Section title="Language">
        <Choose
          label="Language"
          value={voice.data.multilingual ? 'multi' : 'en'}
          onChange={(id) => language.mutate(id === 'multi')}
          options={[
            { value: 'en', label: 'English' },
            { value: 'multi', label: 'Multilingual' },
          ]}
        />
        <Text className={ABOUT}>Multilingual adds Spanish, in the voice you choose below. The first download is about 1 GB.</Text>
        {language.error || why ? <Text className="text-destructive">{language.error ? humanError(language.error) : why}</Text> : null}
      </Section>
      <Section
        title="Voice"
        action={
          <Button variant="outline" size="sm" icon={Volume2} loading={listen.isPending} onPress={() => listen.mutate(choose.variables ?? voice.data.voice)}>
            Listen
          </Button>
        }
      >
        <Choose label="Voice" value={voice.data.voice} onChange={(id) => choose.mutate(id)} options={voices.map((v) => ({ value: v.id, label: v.name }))} />
      </Section>
      <Section
        title="Ringtone"
        action={
          <Button variant="outline" size="sm" icon={Volume2} loading={hear.isPending} onPress={() => hear.mutate(ring.variables ?? voice.data.ringtone)}>
            Listen
          </Button>
        }
      >
        <Text className={`mb-3 ${ABOUT}`}>For when an assistant calls you. Each can have its own, in its settings.</Text>
        <Choose label="Ringtone" value={voice.data.ringtone} onChange={(id) => ring.mutate(id)} options={RINGTONES.map((r) => ({ value: r.id, label: r.name }))} />
      </Section>
      <Section>
        <View className="flex-row">
          <Button variant="outline" size="sm" onPress={() => setAsks(true)}>
            Turn off
          </Button>
        </View>
      </Section>
      <Credits />
      <Confirm
        open={asks}
        onClose={() => setAsks(false)}
        title="Turn calls off?"
        text={`This deletes the download (${formatBytes(size)}).`}
        action="Turn off"
        loading={turnOff.isPending}
        onConfirm={() => turnOff.mutate(undefined, { onSettled: () => setAsks(false) })}
      />
    </>
  )
}

const MADE_WITH = [
  { name: 'Pocket TTS by Kyutai', licence: 'MIT, weights CC BY 4.0', href: 'https://huggingface.co/kyutai/pocket-tts' },
  { name: 'Its voices, by Alba MacKenna (Albert) and from VCTK', licence: 'CC BY 4.0', href: 'https://huggingface.co/kyutai/tts-voices' },
  { name: 'Parakeet Unified by NVIDIA', licence: 'NVIDIA Open Model License', href: 'https://huggingface.co/nvidia/parakeet-unified-en-0.6b' },
  { name: 'Silero VAD', licence: 'MIT', href: 'https://github.com/snakers4/silero-vad' },
]

/** The models: their licences want them named where they're used. The rest is in THIRD_PARTY_NOTICES.md. */
const Credits = () => (
  <Section title="Made with">
    {MADE_WITH.map((m) => (
      <View key={m.href} className="flex-row flex-wrap items-center gap-2 py-1">
        <Link href={m.href}>
          <Text className="text-[13.5px] font-medium hover:underline">{m.name}</Text>
        </Link>
        <Text className="text-[13px] text-muted-foreground">{m.licence}</Text>
      </View>
    ))}
  </Section>
)
