// What goes along with a message: picked here, pasted or shared from another app, and on its way to igor while the person still writes.
import { Image as ExpoImage } from 'expo-image'
import { useEffect, useEffectEvent, useRef, useState } from 'react'
import { Pressable, ScrollView, View, type ScrollViewInstance, type ViewInstance } from 'react-native'
import Reanimated, { FadeIn, FadeOut, LinearTransition } from 'react-native-reanimated'
import { withUniwind } from 'uniwind'
import { api, humanError, isUnreachable } from '@client/api'
import { tryAgain } from '@client/connection'
import { cn, formatBytes } from '@client/format'
import { bring, type KeptFile } from '@client/kept'
import { isPicture } from '@screens/chat/file-part'
import { Button, haptic, Icon, Press, Sheet, Spinner, Text, type IconType } from '@ui'
import { Camera, FileText, Images, Mic, Paperclip, Play, RotateCcw, X } from '@ui/icons'
import { openFile, pick } from '../files'
import { source } from '../ui/source'
import { openPictures } from './viewer'

const SOURCES = [
  { from: 'camera', label: 'Camera', icon: Camera },
  { from: 'photos', label: 'Photos', icon: Images },
  { from: 'files', label: 'Files', icon: FileText },
] as const

export function AttachButton({ onPick }: { onPick: (file: KeptFile) => void }) {
  const [open, setOpen] = useState(false)
  const choose = (from: (typeof SOURCES)[number]['from']) => {
    setOpen(false)
    void pick(from, onPick)
  }
  return (
    <>
      <Button variant="quiet" size="icon" icon={Paperclip} label="Attach files" onPress={() => setOpen(true)} />
      <Sheet open={open} onClose={() => setOpen(false)}>
        <View className="flex-row justify-around py-1">
          {SOURCES.map(({ from, label, icon }) => (
            <Source key={from} label={label} icon={icon} onPress={() => choose(from)} />
          ))}
        </View>
      </Sheet>
    </>
  )
}

const Source = ({ label, icon, onPress }: { label: string; icon: IconType; onPress: () => void }) => (
  <Press onPress={onPress} className="items-center gap-2 rounded-2xl px-4 py-2">
    <View className="size-14 items-center justify-center rounded-full bg-accent">
      <Icon of={icon} className="size-[22px]" />
    </View>
    <Text className="text-[13px] text-muted-foreground">{label}</Text>
  </Press>
)

/** Takes what's kept on this phone to igor. `problems`: why one isn't there, by its id. */
export function useBringing(files: KeptFile[], onGot: (f: KeptFile, got: Awaited<ReturnType<typeof bring>>) => void) {
  const [problems, setProblems] = useState<Record<string, string | undefined>>({})
  const going = useRef(new Map<string, () => void>())
  const got = useEffectEvent(onGot)
  const start = useEffectEvent((f: KeptFile) => {
    going.current.set(f.id, () => {})
    bring(f).then(
      (result) => going.current.has(f.id) && got(f, result),
      (e: unknown) => {
        if (!going.current.has(f.id)) return
        if (isUnreachable(e))
          going.current.set(
            f.id,
            tryAgain(() => start(f)),
          )
        else setProblems((p) => ({ ...p, [f.id]: humanError(e) }))
      },
    )
  })
  useEffect(() => {
    for (const f of files) if (f.uri && !going.current.has(f.id)) start(f)
    // it was taken out, or sent: the chat brings it then
    for (const [id, stop] of going.current) {
      if (files.some((f) => f.id === id)) continue
      stop()
      going.current.delete(id)
    }
  }, [files])
  useEffect(() => {
    const all = going.current
    return () => {
      for (const stop of all.values()) stop()
      all.clear()
    }
  }, [])
  return {
    problems,
    retry(f: KeptFile) {
      setProblems((p) => ({ ...p, [f.id]: undefined }))
      start(f)
    },
  }
}

const Moving = withUniwind(Reanimated.View)
const Shown = withUniwind(ExpoImage)

interface StripProps {
  files: KeptFile[]
  problems: Record<string, string | undefined>
  isAway: boolean
  onRetry: (f: KeptFile) => void
  onRemove: (f: KeptFile) => void
}

/** What's attached. */
export function Strip({ files, problems, isAway, onRetry, onRemove }: StripProps) {
  const asFile = (f: KeptFile) => ({ src: srcOf(f), name: f.name })
  const open = (f: KeptFile, from: ViewInstance | null) => (isPicture(f.mime) ? openPictures(files.filter((x) => isPicture(x.mime)).map(asFile), srcOf(f), from) : void openFile(asFile(f)))
  const row = useRef<ScrollViewInstance>(null)
  const wide = useRef(0)
  /** as far as the right edge */
  const seen = useRef(0)
  // what was added last is in sight, and no gap is left when one goes
  const onWidth = (width: number) => {
    if (width > wide.current || width < seen.current) row.current?.scrollToEnd({ animated: wide.current > 0 })
    wide.current = width
  }
  return (
    <ScrollView
      ref={row}
      onContentSizeChange={onWidth}
      onScroll={({ nativeEvent: e }) => void (seen.current = e.contentOffset.x + e.layoutMeasurement.width)}
      horizontal
      showsHorizontalScrollIndicator={false}
      keyboardShouldPersistTaps="always"
      contentContainerClassName="gap-2 px-3 pt-3"
    >
      {files.map((f) => (
        // where this phone has it stays the same when igor has it too
        <Moving key={source(srcOf(f)).uri} entering={FadeIn.duration(180)} exiting={FadeOut.duration(120)} layout={LinearTransition.duration(180)}>
          <Attached f={f} problem={problems[f.id]} isGoing={!!f.uri && !isAway} onRetry={() => onRetry(f)} onRemove={() => onRemove(f)} onOpen={(from) => open(f, from)} />
        </Moving>
      ))}
    </ScrollView>
  )
}

const srcOf = (f: KeptFile) => f.uri ?? api.fileUrl(f.id)

function Attached({
  f,
  problem,
  isGoing,
  onRetry,
  onRemove,
  onOpen,
}: {
  f: KeptFile
  problem?: string
  isGoing: boolean
  onRetry: () => void
  onRemove: () => void
  onOpen: (from: ViewInstance | null) => void
}) {
  const box = useRef<ViewInstance>(null)
  const isVideo = f.mime.startsWith('video/')
  const remove = () => {
    haptic()
    onRemove()
  }
  const state = problem ? (
    <Press onPress={onRetry} label={`Try ${f.name} again`} className="size-9 items-center justify-center rounded-full bg-destructive">
      <Icon of={RotateCcw} className="size-[18px] text-white" strokeWidth={2.25} />
    </Press>
  ) : isGoing ? (
    <Spinner className="size-5 text-white" />
  ) : null
  if (isPicture(f.mime) || isVideo)
    return (
      <View ref={box} collapsable={false}>
        <Pressable
          onPress={() => onOpen(box.current)}
          accessibilityRole="imagebutton"
          accessibilityLabel={problem ? `${f.name}. ${problem}` : f.name}
          className={cn('size-[72px] overflow-hidden rounded-2xl border border-border bg-muted active:opacity-90', problem && 'border-destructive')}
        >
          <Shown source={source(srcOf(f))} contentFit="cover" transition={120} className="size-full" />
          {state || isVideo ? <View className="absolute inset-0 items-center justify-center bg-black/35">{state ?? <Icon of={Play} className="size-5 text-white" />}</View> : null}
        </Pressable>
        <Pressable
          onPress={remove}
          hitSlop={{ top: 8, right: 8, bottom: 4, left: 4 }}
          accessibilityRole="button"
          accessibilityLabel={`Remove ${f.name}`}
          className="absolute top-1 right-1 size-6 items-center justify-center rounded-full bg-black/60 active:opacity-70"
        >
          <Icon of={X} className="size-3.5 text-white" strokeWidth={2.5} />
        </Pressable>
      </View>
    )
  return (
    <View className={cn('h-[72px] flex-row items-center gap-3 rounded-2xl border border-border bg-muted/60 pr-2 pl-2.5', problem && 'border-destructive/40 bg-destructive-soft')}>
      <View className="size-11 items-center justify-center rounded-xl bg-card">
        {problem ? (
          <Press onPress={onRetry} label={`Try ${f.name} again`}>
            <Icon of={RotateCcw} className="size-5 text-destructive" />
          </Press>
        ) : isGoing ? (
          <Spinner className="size-5" />
        ) : (
          <Icon of={f.isVoice ? Mic : FileText} className="size-5 text-muted-foreground" />
        )}
      </View>
      <Press onPress={() => onOpen(null)} className="max-w-40">
        <Text className="truncate text-[14px] font-medium">{f.isVoice ? 'Voice note' : f.name}</Text>
        <Text className={cn('text-[12px] text-muted-foreground', problem ? 'text-destructive' : 'truncate')}>{problem ?? formatBytes(f.size)}</Text>
      </Press>
      <Button variant="quiet" size="icon-sm" icon={X} label={`Remove ${f.name}`} onPress={remove} />
    </View>
  )
}
