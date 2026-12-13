import { useEffect, useImperativeHandle, useRef, useState, type Ref } from 'react'
import { TextInput, View, type TextInputInstance } from 'react-native'
import Reanimated, { FadeIn, FadeOut, LinearTransition } from 'react-native-reanimated'
import { withUniwind } from 'uniwind'
import type { UploadedFile } from '@shared/api'
import { readDraft, writeDraft } from '@client/draft'
import { oneLine, withQuote, type Reply } from '@client/quote'
import { Button, haptic, Text } from '@ui'
import { ArrowUp, Square, X } from '@ui/icons'

export interface ComposerHandle {
  setText: (text: string) => void
  /** answer this one */
  reply: (to: Reply) => void
}

interface ComposerProps {
  threadId: string
  running: boolean
  placeholder: string
  onSend: (text: string, files: UploadedFile[]) => void
  onStop: () => void
  ref?: Ref<ComposerHandle>
}

const Moving = withUniwind(Reanimated.View)
const Stop = ({ color }: { color?: string }) => <Square size={14} color={color} fill={color} />

/** Where the owner writes. What's in it stays on this phone until it's sent. */
export function Composer({ threadId, running, placeholder, onSend, onStop, ref }: ComposerProps) {
  const [draft, setDraft] = useState(() => readDraft(threadId))
  const { text, files, reply } = draft
  const [stopping, setStopping] = useState(false)
  if (stopping && !running) setStopping(false)
  const field = useRef<TextInputInstance>(null)

  useEffect(() => {
    const timer = setTimeout(() => writeDraft(threadId, draft), 300)
    return () => clearTimeout(timer)
  }, [threadId, draft])
  const now = useRef(draft)
  useEffect(() => void (now.current = draft))
  useEffect(() => () => writeDraft(threadId, now.current), [threadId])

  useImperativeHandle(ref, () => ({
    setText: (text) => {
      setDraft((d) => ({ ...d, text }))
      field.current?.focus()
    },
    reply: (reply) => {
      setDraft((d) => ({ ...d, reply }))
      // after the sheet it was asked for in has gone
      setTimeout(() => field.current?.focus(), 350)
    },
  }))

  const canSend = !!text.trim() || files.length > 0
  const send = () => {
    haptic()
    onSend(withQuote(reply, text.trim()), files)
    const empty = { text: '', files: [], reply: null }
    setDraft(empty)
    writeDraft(threadId, empty)
  }
  const stop = () => {
    haptic()
    setStopping(true)
    onStop()
  }
  return (
    <Moving layout={LinearTransition.duration(180)} className="rounded-[26px] border border-border-strong/70 bg-card shadow-float">
      {reply ? (
        <Moving entering={FadeIn.duration(180)} exiting={FadeOut.duration(120)} className="flex-row items-center gap-2 pt-2.5 pr-2 pl-4">
          <View className="min-w-0 flex-1 border-l-2 border-border-strong pl-2.5">
            <Text className="truncate text-[12.5px] leading-snug font-medium">{reply.who}</Text>
            <Text className="truncate text-[13px] leading-snug text-muted-foreground">{oneLine(reply.text)}</Text>
          </View>
          <Button variant="quiet" size="icon-sm" icon={X} label="Don’t reply to this" onPress={() => setDraft({ ...draft, reply: null })} />
        </Moving>
      ) : null}
      <View className="flex-row items-end">
        <TextInput
          ref={field}
          multiline
          value={text}
          onChangeText={(text) => setDraft((d) => ({ ...d, text }))}
          accessibilityLabel="Message"
          placeholder={placeholder}
          placeholderTextColorClassName="accent-subtle-foreground"
          cursorColorClassName="accent-brand"
          selectionColorClassName="accent-brand/30"
          textAlignVertical="center"
          className="max-h-48 min-h-[52px] flex-1 py-3 pl-4 font-sans text-[16px] text-foreground"
        />
        <View className="p-[7px]">
          {running && !canSend ? (
            <Button size="icon" icon={stopping ? undefined : Stop} loading={stopping} label="Stop" onPress={stop} />
          ) : (
            <Button size="icon" icon={ArrowUp} label="Send" onPress={send} disabled={!canSend} />
          )}
        </View>
      </View>
    </Moving>
  )
}
