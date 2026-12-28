import { useEffect, useImperativeHandle, useRef, useState, type Ref } from 'react'
import { useIsFocused } from 'expo-router'
import { findNodeHandle, TextInput, View, type TextInputInstance } from 'react-native'
import Reanimated, { LinearTransition, ZoomIn } from 'react-native-reanimated'
import { withUniwind } from 'uniwind'
import { useCall } from '@client/call'
import { useConnection } from '@client/connection'
import { readDraft, writeDraft, type Draft } from '@client/draft'
import { letGo, withResult, type KeptFile } from '@client/kept'
import { useVoiceNotes } from '@client/queries'
import { joinWords, oneLine } from '@client/reply'
import { CallBar } from '@screens/chat/call-bar'
import type { ReplyPart } from '@shared/types'
import { Appear, Button, Confirm, go, haptic, Text } from '@ui'
import { ArrowUp, AudioLines, Mic, Square, X } from '@ui/icons'
import { Files } from '../../modules/phone'
import { asKept, leftPhoto } from '../files'
import { AttachButton, Strip, useBringing } from './attach'
import { mayRecord, Recording } from './recorder'

export interface ComposerHandle {
  setText: (text: string) => void
  /** answer this one */
  reply: (to: ReplyPart) => void
  /** a message igor refused: before what's there by now */
  takeBack: (message: { text: string; files: KeptFile[]; reply: ReplyPart | null }) => void
}

interface ComposerProps {
  threadId: string
  agentName: string
  running: boolean
  placeholder: string
  onSend: (text: string, files: KeptFile[], reply: ReplyPart | null) => void
  onStop: () => void
  /** talks with them; undefined: that can't be done now */
  onCall?: () => void
  ref?: Ref<ComposerHandle>
}

const withMore = (d: Draft, text: string, files: KeptFile[]): Draft => ({ ...d, text: text ? joinWords(d.text, text) : d.text, files: [...d.files, ...files] })

/** the composers that are there, by their chat */
const boxes = new Map<string, (text: string, files: KeptFile[]) => void>()

/** Puts something in a chat's composer, whether or not that's open. */
export function put(threadId: string, text: string, files: KeptFile[]) {
  const box = boxes.get(threadId)
  if (box) box(text, files)
  else writeDraft(threadId, withMore(readDraft(threadId), text, files))
}

const Moving = withUniwind(Reanimated.View)
const Stop = ({ color }: { color?: string }) => <Square size={14} color={color} fill={color} />

/** Where the owner writes. What's in it stays on this phone until it's sent. */
export function Composer({ threadId, agentName, running, placeholder, onSend, onStop, onCall, ref }: ComposerProps) {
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

  const focus = () => {
    // it may be in there with the keyboard put away: then only coming again brings that
    field.current?.blur()
    field.current?.focus()
  }
  useImperativeHandle(ref, () => ({
    setText: (text) => {
      setDraft((d) => ({ ...d, text }))
      focus()
    },
    reply: (reply) => {
      setDraft((d) => ({ ...d, reply }))
      focus()
    },
    takeBack: (m) => {
      setDraft((d) => ({ text: [m.text, d.text].filter(Boolean).join('\n\n'), files: [...m.files, ...d.files], reply: m.reply }))
      focus()
    },
  }))

  const add = (text: string, files: KeptFile[]) => setDraft((d) => withMore(d, text, files))
  useEffect(() => {
    boxes.set(threadId, add)
    void leftPhoto((f) => add('', [f]))
    const id = findNodeHandle(field.current)
    void Files.takePastes(id)
    const pastes = Files.addListener('pasted', (e) => void (e.field === id && asKept(e.files, (f) => add('', [f]))))
    return () => {
      boxes.delete(threadId)
      pastes.remove()
    }
  }, [threadId])

  // ---- what goes along ------------------------------------------------------------------------------

  const { problems, retry } = useBringing(files, (f, got) => setDraft((d) => (d.files.some((x) => x.id === f.id) ? { ...d, ...withResult(d, f, got) } : d)))
  const isAway = useConnection() !== 'here'
  const remove = (f: KeptFile) => {
    letGo(f)
    setDraft((d) => ({ ...d, files: d.files.filter((x) => x.id !== f.id) }))
  }
  /** in a moment there are words in the empty field, so that's what it says */
  const isSoon = (f: KeptFile) => !!f.isVoice && !isAway && !problems[f.id] && !text
  const shown = files.filter((f) => !isSoon(f))
  const isWriting = shown.length < files.length

  // ---- voice ----------------------------------------------------------------------------------------

  const voiceNotes = useVoiceNotes()
  const [isRecording, setRecording] = useState(false)
  const [asksSetUp, setAsksSetUp] = useState(false)
  const record = async () => {
    haptic()
    const isOff = (v: typeof voiceNotes) => v.data?.isSetUp === false
    // it may have been set up since
    if (isOff(voiceNotes) && isOff(await voiceNotes.refetch())) return setAsksSetUp(true)
    if (await mayRecord()) setRecording(true)
  }
  const recorded = (note: KeptFile | null, isToSend: boolean) => {
    setRecording(false)
    if (!note) return
    if (isToSend) sendWith([note])
    else put(threadId, '', [note])
  }

  // the microphone is the call's
  const isCalling = !!useCall()

  const canSend = !!text.trim() || files.length > 0
  const sendWith = (more: KeptFile[]) => {
    onSend(text.trim(), [...files, ...more], reply)
    const empty = { text: '', files: [], reply: null }
    setDraft(empty)
    writeDraft(threadId, empty)
  }
  const send = () => {
    haptic()
    sendWith([])
  }
  const stop = () => {
    haptic()
    setStopping(true)
    onStop()
  }
  return (
    <Moving layout={LinearTransition.duration(180)} className="rounded-[26px] border border-border-strong/70 bg-card shadow-float">
      {/* a page over this one shows that there's a call itself */}
      {useIsFocused() ? <CallBar threadId={threadId} onOpen={go} /> : null}
      {reply ? (
        <Appear className="flex-row items-center gap-2 pt-2.5 pr-2 pl-4">
          <View className="min-w-0 flex-1 border-l-2 border-border-strong pl-2.5">
            <Text className="truncate text-[12.5px] leading-snug font-medium">{reply.mine ? 'You' : agentName}</Text>
            <Text className="truncate text-[13px] leading-snug text-muted-foreground">{oneLine(reply.text)}</Text>
          </View>
          <Button variant="quiet" size="icon-sm" icon={X} label="Don’t reply to this" onPress={() => setDraft({ ...draft, reply: null })} />
        </Appear>
      ) : null}
      {shown.length ? (
        <Appear>
          <Strip files={shown} problems={problems} isAway={isAway} onRetry={retry} onRemove={remove} />
        </Appear>
      ) : null}
      <View className="flex-row items-end">
        <View className="py-[7px] pl-[7px]">
          <AttachButton onPick={(f) => add('', [f])} />
        </View>
        <TextInput
          ref={field}
          multiline
          value={text}
          onChangeText={(text) => setDraft((d) => ({ ...d, text }))}
          accessibilityLabel="Message"
          placeholder={isWriting ? 'Writing down what you said…' : placeholder}
          placeholderTextColorClassName="accent-subtle-foreground"
          cursorColorClassName="accent-brand"
          selectionColorClassName="accent-brand/30"
          textAlignVertical="center"
          className="max-h-48 min-h-[52px] flex-1 px-2 py-3 font-sans text-[16px] text-foreground"
        />
        <View className="flex-row gap-1 p-[7px]">
          {canSend || isCalling ? null : <Button variant={running || onCall ? 'quiet' : 'primary'} size="icon" icon={Mic} label="Record a voice note" onPress={() => void record()} />}
          {onCall && !canSend ? <Button variant={running ? 'quiet' : 'primary'} size="icon" icon={AudioLines} label={`Talk with ${agentName}`} onPress={onCall} /> : null}
          {running ? <Button variant={canSend ? 'secondary' : 'primary'} size="icon" icon={stopping ? undefined : Stop} loading={stopping} label="Stop" onPress={stop} /> : null}
          {canSend ? (
            <Moving key="send" entering={ZoomIn.duration(140)}>
              <Button size="icon" icon={ArrowUp} label="Send" onPress={send} />
            </Moving>
          ) : null}
        </View>
        {isRecording ? <Recording onEnd={recorded} /> : null}
      </View>
      <Confirm
        open={asksSetUp}
        onClose={() => setAsksSetUp(false)}
        title="Voice notes need a key first"
        text="Another service, Groq, turns what you say into text. Its key is free and takes a minute."
        action="Set it up"
        onConfirm={() => {
          setAsksSetUp(false)
          go('/settings/voice')
        }}
      />
    </Moving>
  )
}
