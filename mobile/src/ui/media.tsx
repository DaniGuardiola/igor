import { formatHex } from 'culori'
import { useAudioPlayer, useAudioPlayerStatus } from 'expo-audio'
import { Image as ExpoImage } from 'expo-image'
import { useState } from 'react'
import { Modal, Pressable, Text as RNText, View as RNView } from 'react-native'
import { Path, Svg } from 'react-native-svg'
import { useUniwind, withUniwind } from 'uniwind'
import { cn, formatDuration, hash, initials } from '@client/format'
import { LOGOS } from '@screens/logos'
import type { BrainId } from '@shared/types'
import { Button, Dot, Glyph, Text, type IconType } from './base'
import { ImageOff, Pause, Play, Sparkles } from './icons'
import { source } from './source'

const Shown = withUniwind(ExpoImage)

/** Without a label it is only for the eye. */
export const Image = ({ src, label, className }: { src: string; label?: string; className?: string }) => (
  <Shown source={source(src)} accessibilityLabel={label} accessible={!!label} contentFit="cover" cachePolicy="memory-disk" transition={120} className={className} />
)

/** A picture in a chat: small, and the whole of it when pressed. One that's gone is its name. `inRow`: next to others, all as high. */
export function Picture({ src, name, inRow }: { src: string; name: string; inRow?: boolean }) {
  const [open, setOpen] = useState(false)
  const [ratio, setRatio] = useState(4 / 3)
  const [gone, setGone] = useState(false)
  const from = source(src)
  const height = inRow ? 160 : 240
  if (gone)
    return (
      <RNView className="max-w-full flex-row items-center gap-2 rounded-xl bg-muted px-4" style={{ height: inRow ? height : 56 }}>
        <Glyph of={ImageOff} size={16} className="text-muted-foreground" strokeWidth={1.75} />
        <Text className="max-w-48 truncate text-[13px] text-muted-foreground">{name}</Text>
      </RNView>
    )
  return (
    <>
      <Pressable
        onPress={() => setOpen(true)}
        accessibilityRole="imagebutton"
        accessibilityLabel={`Open ${name}`}
        style={{ height, width: Math.min(inRow ? 288 : 320, height * ratio) }}
        className="max-w-full overflow-hidden rounded-xl border border-border bg-muted active:opacity-90"
      >
        <Shown
          source={from}
          onLoad={(e) => setRatio(e.source.width / e.source.height)}
          onError={() => setGone(true)}
          contentFit="cover"
          cachePolicy="memory-disk"
          transition={120}
          className="size-full"
        />
      </Pressable>
      <Modal visible={open} transparent statusBarTranslucent navigationBarTranslucent animationType="fade" onRequestClose={() => setOpen(false)}>
        <Pressable className="flex-1 bg-black" onPress={() => setOpen(false)} accessibilityLabel={`${name}. Close`}>
          <Shown source={from} contentFit="contain" className="flex-1" />
        </Pressable>
      </Modal>
    </>
  )
}

/** A recording: play, stop, how far it is. */
export function Sound({ src }: { src: string }) {
  const player = useAudioPlayer(source(src))
  const { playing, currentTime, duration, didJustFinish } = useAudioPlayerStatus(player)
  const toggle = async () => {
    if (playing) return player.pause()
    if (didJustFinish || currentTime >= duration) await player.seekTo(0)
    player.play()
  }
  return (
    <RNView className="h-12 w-72 max-w-full flex-row items-center gap-3 self-start rounded-full bg-muted pr-4 pl-1.5">
      <Button size="icon" icon={playing ? Pause : Play} label={playing ? 'Pause' : 'Play'} onPress={() => void toggle()} />
      <RNView className="h-1 flex-1 overflow-hidden rounded-full bg-border-strong">
        <RNView className="h-full bg-brand" style={{ width: `${duration ? (currentTime / duration) * 100 : 0}%` }} />
      </RNView>
      <Text className="text-[12px] text-muted-foreground tabular-nums">{formatDuration((playing ? currentTime : duration) * 1000)}</Text>
    </RNView>
  )
}

const STATUS = { working: { tone: 'brand', label: 'Working' }, approval: { tone: 'warning', label: 'Needs your OK' }, hands: { tone: 'warning', label: 'Needs you' } } as const

interface AvatarProps {
  name: string
  src?: string | null
  size?: number
  /** the name its colour comes from, while that isn't this one: '' has none yet */
  colorOf?: string
  status?: 'idle' | keyof typeof STATUS | null
}

/** The assistant's picture, or its letter in a colour that comes from the name (a sparkle while it has none). */
export function Avatar({ name, src, size = 32, colorOf = name, status }: AvatarProps) {
  const dark = useUniwind().theme === 'dark'
  const h = hash(colorOf.toLowerCase()) % 360
  const color = (l: number, c: number) => formatHex({ mode: 'oklch', l, c, h })
  const colored = !!colorOf.trim()
  const round = { width: size, height: size, borderRadius: size }
  const EDGE = 'border border-black/5 dark:border-white/10'
  const dot = status && status !== 'idle' ? STATUS[status] : null
  return (
    <RNView style={{ width: size, height: size }}>
      {src ? (
        <Shown source={source(src)} style={round} contentFit="cover" className={EDGE} />
      ) : !name.trim() ? (
        <RNView style={round} className="items-center justify-center border-[1.5px] border-dashed border-brand/45 bg-brand-soft">
          <Glyph of={Sparkles} size={Math.round(size * 0.44)} className="text-brand-text" strokeWidth={1.75} />
        </RNView>
      ) : (
        <RNView style={{ ...round, ...(colored && { backgroundColor: dark ? color(0.34, 0.06) : color(0.9, 0.05) }) }} className={cn('items-center justify-center bg-brand-soft', EDGE)}>
          <RNText
            allowFontScaling={false}
            importantForAccessibility="no"
            className="font-sans font-semibold tracking-tight text-brand-text"
            style={{ fontSize: Math.round(size * 0.42), ...(colored && { color: dark ? color(0.9, 0.06) : color(0.42, 0.09) }) }}
          >
            {initials(name)}
          </RNText>
        </RNView>
      )}
      {dot ? (
        <RNView className="absolute -right-1 -bottom-1 rounded-full bg-background p-0.5">
          <Dot tone={dot.tone} pulse={status === 'working'} label={dot.label} className={size >= 40 ? 'size-3' : 'size-2.5'} />
        </RNView>
      ) : null}
    </RNView>
  )
}

const Mark = withUniwind(
  ({ path, size, color }: { path: string; size?: number; color?: string }) => (
    <Svg viewBox="0 0 24 24" width={size} height={size}>
      <Path d={path} fill={color} />
    </Svg>
  ),
  { size: { fromClassName: 'className', styleProperty: 'width' }, color: { fromClassName: 'className', styleProperty: 'color' } },
)

export const BrainLogo = ({ id, className }: { id: BrainId; className?: string }) => <Mark path={LOGOS[id].path} className={cn('size-4', LOGOS[id].className, className)} />

const asIcon = (id: BrainId): IconType =>
  function Brain({ size }) {
    return <Mark path={LOGOS[id].path} size={size} className={LOGOS[id].className} />
  }
/** The same for a part that wants an icon */
export const brainIcons: Record<BrainId, IconType> = { claude: asIcon('claude'), chatgpt: asIcon('chatgpt') }
