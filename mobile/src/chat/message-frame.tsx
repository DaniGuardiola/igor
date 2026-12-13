// What can be done with a message: a finger held on it brings a sheet.
import { createContext, useContext, useState } from 'react'
import { Pressable, Share } from 'react-native'
import { api } from '@client/api'
import { formatMoment } from '@client/format'
import { wordsOf, type Reply } from '@client/quote'
import type { MessageFrame } from '@screens/chat/messages'
import { copy, haptic, Markdown, Sheet, View } from '@ui'
import { Copy, Download, Reply as ReplyIcon, Share2, TextCursor } from '@ui/icons'
import { Selectable } from '@ui/markdown'
import { Pick } from '@ui/sheet'
import { Hold, saveFile, shareFile, type ChatFile } from '../files'

/** Answers a message. */
export const ReplyTo = createContext<{ reply: (to: Reply) => void; agentName: string }>({ reply: () => {}, agentName: '' })

export const PhoneFrame: MessageFrame = ({ parts, mine, from, at, foot, children }) => {
  const { reply, agentName } = useContext(ReplyTo)
  const [open, setOpen] = useState<'actions' | 'text' | null>(null)
  /** most of a long chat's never are */
  const [wasOpen, setWasOpen] = useState(false)
  /** the file a finger was held on; a message that's nothing else is held too */
  const [held, setHeld] = useState<ChatFile | null>(null)
  const words = wordsOf(parts)
  const text = parts.flatMap((p) => (p.type === 'text' && !p.private && p.text.trim() ? [p.text.trim()] : [])).join('\n\n')
  const files = parts.filter((p) => p.type === 'file')
  const file = held ?? (files.length === 1 && !text ? { src: api.fileUrl(files[0].fileId), name: files[0].name } : null)
  const close = () => setOpen(null)
  const hold = (file: ChatFile | null) => {
    haptic()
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
      <Pressable accessible={false} disabled={!words} delayLongPress={350} onLongPress={() => hold(null)} className={mine ? 'min-w-0 items-end' : 'min-w-0'}>
        <Hold value={hold}>{children}</Hold>
      </Pressable>
      {foot ? <View className={mine ? 'items-end' : undefined}>{foot}</View> : null}
      {wasOpen ? (
        <>
          <Sheet open={open === 'actions'} onClose={close} title={formatMoment(at)}>
            <Pick label="Reply" icon={ReplyIcon} onPress={then(() => reply({ who: mine ? 'You' : (from ?? agentName), text: words }))} />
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
