// What can be done with a message: a finger held on it brings a sheet, and one that pulls it to the right answers it.
import { createContext, useContext, useEffect, useState } from 'react'
import { Animated, Keyboard, Pressable, Share, View } from 'react-native'
import { withUniwind } from 'uniwind'
import { api } from '@client/api'
import { formatMoment } from '@client/format'
import { wordsOf } from '@client/reply'
import type { MessageFrame } from '@screens/chat/messages'
import type { ReplyPart } from '@shared/types'
import { copy, haptic, Markdown, Sheet } from '@ui'
import { Copy, Download, Reply as ReplyIcon, Share2, TextCursor } from '@ui/icons'
import { Hold, HOLD } from '@ui/base'
import { Selectable } from '@ui/markdown'
import { Pick } from '@ui/sheet'
import { saveFile, shareFile, type ChatFile } from '../files'
import { Emojis } from './emojis'
import { SwipeToReply } from './swipe-to-reply'

/** Answers a message. */
export const ReplyTo = createContext<(to: ReplyPart) => void>(() => {})

/** It's what was looked for; another object each time. */
export const Found = createContext<object | null>(null)

/** by then the sheet is, and the keyboard can come */
const GONE = 350

const Soft = withUniwind(Animated.View)

/** Lit softly for a moment. It goes over the whole width, as what's in a message can have any shape. */
function Light({ of }: { of: object }) {
  const [at] = useState(() => new Animated.Value(0))
  useEffect(() => {
    const to = (toValue: number, duration: number, delay: number) => Animated.timing(at, { toValue, duration, delay, useNativeDriver: true })
    const light = Animated.sequence([to(1, 250, 250), to(0, 900, 700)])
    at.setValue(0)
    light.start()
    return () => light.stop()
  }, [at, of])
  return <Soft pointerEvents="none" style={{ opacity: at }} className="absolute -inset-x-4 -inset-y-1 bg-brand/15" />
}

export const PhoneFrame: MessageFrame = ({ parts, mine, at, to, foot, reactions, onReact, children }) => {
  const reply = useContext(ReplyTo)
  const found = useContext(Found)
  const [open, setOpen] = useState<'actions' | 'text' | null>(null)
  /** most of a long chat's never are */
  const [wasOpen, setWasOpen] = useState(false)
  /** the file a finger was held on; a message that's nothing else is held too */
  const [held, setHeld] = useState<ChatFile | null>(null)
  const words = wordsOf(parts)
  // steps alone: there is nothing in it to do something with
  const isSaid = !!at && !!words
  const answer = to && (() => reply(to))
  const text = parts.flatMap((p) => (p.type === 'text' && !p.private && p.text.trim() ? [p.text.trim()] : [])).join('\n\n')
  const files = parts.filter((p) => p.type === 'file')
  const file = held ?? (files.length === 1 && !text ? { src: api.fileUrl(files[0].fileId), name: files[0].name } : null)
  const close = () => setOpen(null)
  const hold = (file: ChatFile | null) => {
    haptic()
    // or it comes back by itself when the sheet goes
    Keyboard.dismiss()
    setHeld(file)
    setWasOpen(true)
    setOpen('actions')
  }
  const then = (run: () => void) => () => {
    close()
    run()
  }
  return (
    <>
      <View>
        {found ? <Light of={found} /> : null}
        <SwipeToReply onReply={(isSaid && answer) || undefined}>
          <Pressable accessible={false} disabled={!isSaid} delayLongPress={HOLD} onLongPress={() => hold(null)} className={mine ? 'min-w-0 items-end' : 'min-w-0'}>
            <Hold value={isSaid ? hold : null}>{children}</Hold>
          </Pressable>
        </SwipeToReply>
      </View>
      {foot ? <View className={mine ? 'items-end' : undefined}>{foot}</View> : null}
      {wasOpen ? (
        <>
          <Sheet open={open === 'actions'} onClose={close} title={formatMoment(at!)}>
            {onReact ? (
              <Emojis
                chosen={reactions}
                onReact={(emoji) => {
                  haptic()
                  close()
                  onReact(emoji)
                }}
              />
            ) : null}
            {answer ? <Pick label="Reply" icon={ReplyIcon} onPress={then(() => void setTimeout(answer, GONE))} /> : null}
            {file ? (
              <>
                <Pick label="Save" icon={Download} onPress={then(() => void saveFile(file))} />
                <Pick label="Share" icon={Share2} onPress={then(() => void shareFile(file))} />
              </>
            ) : text ? (
              <>
                <Pick label="Copy" icon={Copy} onPress={then(() => void copy(text))} />
                <Pick label="Select text" icon={TextCursor} onPress={() => setOpen('text')} />
                <Pick label="Share" icon={Share2} onPress={then(() => void Share.share({ message: text }))} />
              </>
            ) : null}
          </Sheet>
          <Sheet open={open === 'text'} onClose={close}>
            <Selectable value>
              <Markdown text={text} />
            </Selectable>
          </Sheet>
        </>
      ) : null}
    </>
  )
}
