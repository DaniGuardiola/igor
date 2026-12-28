import { formatHex } from 'culori'
import { createAudioPlayer, useAudioPlayer, useAudioPlayerStatus, type AudioPlayer } from 'expo-audio'
import { File, Paths } from 'expo-file-system'
import { Image as ExpoImage } from 'expo-image'
import { useContext, useEffect, useRef, useState } from 'react'
import { Pressable, Text as RNText, View as RNView, type ViewInstance } from 'react-native'
import { Path, Svg } from 'react-native-svg'
import { useUniwind, withUniwind } from 'uniwind'
import { whenBack } from '@client/connection'
import { cn, formatDuration, hueOf, initials } from '@client/format'
import { host } from '@client/host'
import { send } from '@client/send'
import { LOGOS } from '@screens/logos'
import type { BrainId } from '@shared/types'
import { Gallery, openPictures, ratios } from '../chat/viewer'
import { openFile } from '../files'
import { follow } from './actions'
import { Button, Dot, Glyph, Hold, HOLD, Press, Spinner, Text, type Box, type IconType } from './base'
import { ImageOff, Pause, Play, Sparkles } from './icons'
import { source } from './source'

const Shown = withUniwind(ExpoImage)

/** Without a label it is only for the eye. */
export const Image = ({ src, label, className }: { src: string; label?: string; className?: string }) => (
  <Shown source={source(src)} accessibilityLabel={label} accessible={!!label} contentFit="cover" cachePolicy="memory-disk" transition={120} className={className} />
)

/** A picture in a chat: small, and the whole of it when pressed. One that's gone is its name. `inRow`: next to others, all as high. */
export function Picture({ src, name, inRow }: { src: string; name: string; inRow?: boolean }) {
  const from = source(src)
  const [ratio, setRatio] = useState(ratios.get(from.uri) ?? 4 / 3)
  const [gone, setGone] = useState(false)
  // or igor can't be reached
  useEffect(() => (gone ? whenBack(() => setGone(false)) : undefined), [gone])
  const box = useRef<ViewInstance>(null)
  const gallery = useContext(Gallery)
  const hold = useContext(Hold)
  const height = inRow ? 160 : 240
  if (gone)
    return (
      <RNView className="max-w-full flex-row items-center gap-2 rounded-xl bg-muted px-4" style={{ height: inRow ? height : 56 }}>
        <Glyph of={ImageOff} size={16} className="text-muted-foreground" strokeWidth={1.75} />
        <Text className="max-w-48 truncate text-[13px] text-muted-foreground">{name}</Text>
      </RNView>
    )
  const open = () => {
    const all = gallery()
    void openPictures(all.some((f) => f.src === src) ? all : [{ src, name }], src, box.current)
  }
  return (
    <Pressable
      ref={box}
      onPress={open}
      onLongPress={hold ? () => hold({ src, name }) : undefined}
      delayLongPress={HOLD}
      accessibilityRole="imagebutton"
      accessibilityLabel={`Open ${name}`}
      style={{ height, width: Math.min(inRow ? 288 : 320, height * ratio) }}
      className="max-w-full overflow-hidden rounded-xl border border-border bg-muted active:opacity-90"
    >
      <Shown
        source={from}
        onLoad={(e) => {
          ratios.set(from.uri, e.source.width / e.source.height)
          setRatio(e.source.width / e.source.height)
        }}
        onError={() => setGone(true)}
        contentFit="cover"
        cachePolicy="memory-disk"
        transition={120}
        className="size-full"
      />
    </Pressable>
  )
}

/** Goes to a place in igor or on the web, or opens a file in the app for its kind, under the name in `download`. */
export function Link({ href, download, children, ...rest }: Box & { href: string; download?: string }) {
  const hold = useContext(Hold)
  const [isComing, setComing] = useState(false)
  const file = download ? { src: href, name: download } : null
  const open = async () => {
    if (!file) return follow(href)
    // one that's here already needs no sign of it
    const soon = setTimeout(setComing, 250, true)
    await openFile(file)
    clearTimeout(soon)
    setComing(false)
  }
  return (
    <Press onPress={() => void open()} onLongPress={file && hold ? () => hold(file) : undefined} disabled={isComing} {...rest}>
      {children}
      {isComing ? <Spinner /> : null}
    </Press>
  )
}

/** A recording: play, stop, how far it is. */
export function Sound({ src, name }: { src: string; name: string }) {
  const hold = useContext(Hold)
  const player = useAudioPlayer(source(src))
  const { playing, currentTime, duration, didJustFinish } = useAudioPlayerStatus(player)
  const toggle = async () => {
    if (playing) return player.pause()
    if (didJustFinish || currentTime >= duration) await player.seekTo(0)
    player.play()
  }
  return (
    <Pressable
      accessible={false}
      onLongPress={hold ? () => hold({ src, name }) : undefined}
      delayLongPress={HOLD}
      className="w-80 max-w-full flex-row items-center gap-3 rounded-xl border border-border bg-card py-2.5 pr-4 pl-3"
    >
      <Button size="icon" variant="secondary" icon={playing ? Pause : Play} label={`${playing ? 'Pause' : 'Play'} ${name}`} onPress={() => void toggle()} />
      <RNView className="min-w-0 flex-1 gap-1.5">
        <Text className="truncate text-[14px] font-medium">{name}</Text>
        <RNView className="flex-row items-center gap-3">
          <RNView className="h-1 flex-1 overflow-hidden rounded-full bg-border-strong">
            <RNView className="h-full bg-brand" style={{ width: `${duration ? (currentTime / duration) * 100 : 0}%` }} />
          </RNView>
          <Text className="text-[12px] text-muted-foreground tabular-nums">{formatDuration((playing ? currentTime : duration) * 1000)}</Text>
        </RNView>
      </RNView>
    </Pressable>
  )
}

let playing: AudioPlayer | null = null
let plays = 0
/** Plays a short sound of igor's, once; the one before stops. */
export async function play(url: string) {
  const my = ++plays
  playing?.remove()
  playing = null
  const res = await send(url.replace(host.address, ''))
  if (!res.ok) throw new Error('Couldn’t play it.')
  const sound = await res.arrayBuffer()
  if (my !== plays) return
  const file = new File(Paths.cache, 'sound')
  file.write(new Uint8Array(sound))
  playing = createAudioPlayer(file.uri)
  playing.play()
}

const STATUS = { working: { tone: 'brand', label: 'Working' }, approval: { tone: 'warning', label: 'Needs your OK' }, hands: { tone: 'warning', label: 'Needs you' } } as const

interface AvatarProps {
  name: string
  src?: string | null
  size?: number
  /** where its colour comes from, when that isn't the name: '' has none yet */
  colorOf?: string
  status?: 'idle' | keyof typeof STATUS | null
}

/** The assistant's picture, or its letter in a colour that comes from the name (a sparkle while it has none). */
export function Avatar({ name, src, size = 32, colorOf = name, status }: AvatarProps) {
  const dark = useUniwind().theme === 'dark'
  const h = hueOf(colorOf)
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
