import { Image as ExpoImage } from 'expo-image'
import { formatHex } from 'culori'
import { Children, createContext, useContext, useEffect, useState, type ComponentType, type ReactNode } from 'react'
import { Animated, Pressable, ScrollView, Text as RNText, View as RNView } from 'react-native'
import Reanimated, { Easing, FadeIn, FadeInDown, FadeOut, LinearTransition, useReducedMotion } from 'react-native-reanimated'
import { useUniwind, withUniwind } from 'uniwind'
import { host } from '@client/host'
import { cn, hash, initials } from '@client/format'
import { buttonVariants, type ButtonLook } from '@screens/look'
import { Sparkles } from './icons'

export interface Box {
  className?: string
  children?: ReactNode
  /** what a screen reader says */
  label?: string
}

/** A border has igor's colour unless it says another, as in the browser. */
export const box = (className?: string) => (className?.includes('border') ? cn('border-border', className) : className)

export const View = ({ className, children, label, list }: Box & { list?: boolean }) => (
  <RNView className={box(className)} accessibilityLabel={label} accessibilityRole={list ? 'list' : undefined}>
    {children}
  </RNView>
)

export const Scroll = ({ className, children, label, horizontal }: Box & { horizontal?: boolean }) => (
  <ScrollView className={box(className)} accessibilityLabel={label} horizontal={horizontal} showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled">
    {children}
  </ScrollView>
)

/** What is in a button or a pill has its colour, and grows with the phone's text size only as far as its height allows. */
export const Ink = createContext<{ text: string; icon: string } | null>(null)
const InText = createContext(false)

/** The classes of `className` that are about text: they do nothing on the view around it. */
const inkOf = (className: string) =>
  className
    .split(' ')
    .filter((c) => /^(text|font)-/.test(c))
    .join(' ')

/** A browser's lines are 1.5 high unless the class says otherwise. */
const OWN_LEADING = /(^| )(leading-|text-(xs|sm|base|lg|\d?xl)( |$))/

export function Text({ className, children, label, heading, lines }: Box & { heading?: boolean; lines?: number }) {
  const inside = useContext(InText)
  const ink = useContext(Ink)
  const look = inside ? className : cn('font-sans text-[15px] text-foreground', ink?.text, className)
  return (
    <InText value>
      <RNText
        numberOfLines={lines ?? (className?.split(' ').includes('truncate') ? 1 : undefined)}
        maxFontSizeMultiplier={ink ? 1.2 : undefined}
        accessibilityLabel={label}
        accessibilityRole={heading ? 'header' : undefined}
        className={inside || OWN_LEADING.test(look ?? '') ? look : `${look} leading-normal`}
      >
        {children}
      </RNText>
    </InText>
  )
}

export interface PressProps extends Box {
  onPress?: () => void
  onLongPress?: () => void
  disabled?: boolean
  expanded?: boolean
  checked?: boolean
}

export const Press = ({ className, children, label, onPress, onLongPress, disabled, expanded, checked }: PressProps) => (
  <Pressable
    onPress={onPress}
    onLongPress={onLongPress}
    disabled={disabled}
    hitSlop={8}
    className={cn('active:opacity-60', box(className))}
    accessibilityLabel={label}
    accessibilityRole={checked === undefined ? 'button' : 'checkbox'}
    accessibilityState={{ disabled, expanded, checked }}
  >
    {children}
  </Pressable>
)

export type IconType = ComponentType<{ size?: number; color?: string; strokeWidth?: number }>

const Glyph = withUniwind(({ of: Of, size, color, strokeWidth }: { of: IconType; size?: number; color?: string; strokeWidth: number }) => <Of size={size} color={color} strokeWidth={strokeWidth} />, {
  size: { fromClassName: 'className', styleProperty: 'width' },
  color: { fromClassName: 'className', styleProperty: 'color' },
})

export function Icon({ of, className, strokeWidth = 1.75 }: { of: IconType; className?: string; strokeWidth?: number }) {
  const ink = useContext(Ink)
  return <Glyph of={of} className={cn('size-4 text-foreground', ink?.icon, className)} strokeWidth={strokeWidth} />
}

/** Goes on for ever. React Native's own driver, so a busy answer doesn't stop it; still when the phone is set to less motion. */
function useLoop(duration: number, easing = (t: number) => t) {
  const still = useReducedMotion()
  const [at] = useState(() => new Animated.Value(0))
  useEffect(() => {
    if (still) return
    const loop = Animated.loop(Animated.timing(at, { toValue: 1, duration, easing, useNativeDriver: true }))
    loop.start()
    return () => loop.stop()
  }, [at, duration, easing, still])
  return at
}

const pulse = (at: Animated.Value, from: number, to: number) => at.interpolate({ inputRange: [0, 0.5, 1], outputRange: [from, to, from] })

const Ring = withUniwind(
  ({ size = 16, color }: { size?: number; color?: string }) => {
    const at = useLoop(1000)
    const ring = { position: 'absolute', width: size, height: size, borderRadius: size, borderWidth: size / 9.6, borderColor: color } as const
    return (
      <RNView style={{ width: size, height: size }}>
        <RNView style={{ ...ring, opacity: 0.2 }} />
        <Animated.View style={{ ...ring, borderColor: 'transparent', borderTopColor: color, transform: [{ rotate: at.interpolate({ inputRange: [0, 1], outputRange: ['0deg', '360deg'] }) }] }} />
      </RNView>
    )
  },
  { size: { fromClassName: 'className', styleProperty: 'width' }, color: { fromClassName: 'className', styleProperty: 'color' } },
)

export function Spinner({ className }: { className?: string }) {
  const ink = useContext(Ink)
  return <Ring className={cn('size-4 text-muted-foreground', ink?.icon, className)} />
}

/** A line about something that is still going on. */
export function Working({ className, children }: Box) {
  const at = useLoop(2200)
  return (
    <Animated.View style={{ flexShrink: 1, opacity: pulse(at, 0.55, 1) }}>
      <Text className={className}>{children}</Text>
    </Animated.View>
  )
}

export function Skeleton({ className }: { className?: string }) {
  const at = useLoop(2000)
  return (
    <Animated.View style={{ opacity: pulse(at, 1, 0.5) }}>
      <RNView className={cn('rounded-lg bg-muted', className)} />
    </Animated.View>
  )
}

/** A string becomes a Text, what else there is stays. */
const inked = (children: ReactNode) => Children.map(children, (c) => (typeof c === 'string' || typeof c === 'number' ? <Text>{c}</Text> : c))

const ICON_IN = { xs: 'size-3.5', sm: 'size-4', md: 'size-4', lg: 'size-[18px]', icon: 'size-[18px]', 'icon-sm': 'size-4', 'icon-xs': 'size-3.5' }

export function Button({ variant = 'primary', size = 'md', className, children, label, onPress, loading, disabled }: PressProps & ButtonLook & { loading?: boolean }) {
  const look = cn(buttonVariants({ variant, size }), className)
  const text = inkOf(look)
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled || loading}
      hitSlop={8}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: disabled || loading, busy: loading }}
      className={cn('flex-row border-border active:opacity-80', look, (disabled || loading) && 'opacity-45')}
    >
      <Ink value={{ text, icon: cn(text, ICON_IN[size ?? 'md']) }}>
        {loading ? <Spinner className="size-4" /> : null}
        {loading && size?.startsWith('icon') ? null : inked(children)}
      </Ink>
    </Pressable>
  )
}

export type Tone = 'neutral' | 'success' | 'warning' | 'danger' | 'brand'

const TONE: Record<Tone, { box: string; text: string; dot: string }> = {
  neutral: { box: 'bg-muted', text: 'text-muted-foreground', dot: 'bg-subtle-foreground' },
  success: { box: 'bg-success-soft', text: 'text-success', dot: 'bg-success' },
  warning: { box: 'bg-warning-soft', text: 'text-warning-foreground', dot: 'bg-warning' },
  danger: { box: 'bg-destructive-soft', text: 'text-destructive', dot: 'bg-destructive' },
  brand: { box: 'bg-brand-soft', text: 'text-brand', dot: 'bg-brand' },
}

function Pulse({ children }: { children: ReactNode }) {
  const at = useLoop(1600)
  return <Animated.View style={{ opacity: pulse(at, 1, 0.45), transform: [{ scale: pulse(at, 1, 0.8) }] }}>{children}</Animated.View>
}

export function Dot({ tone, pulse: pulses, className, label }: { tone: Tone; pulse?: boolean; className?: string; label?: string }) {
  const dot = <RNView accessibilityLabel={label} className={cn('size-2 rounded-full', TONE[tone].dot, className)} />
  return pulses ? <Pulse>{dot}</Pulse> : dot
}

export const Pill = ({ tone = 'neutral', dot, pulse: pulses, children, className }: { tone?: Tone; dot?: boolean; pulse?: boolean; children: ReactNode; className?: string }) => (
  <RNView className={cn('h-6 flex-row items-center gap-1.5 self-start rounded-full px-2.5', TONE[tone].box, className)}>
    {dot ? <Dot tone={tone} pulse={pulses} className="size-1.5" /> : null}
    <Ink value={{ text: cn('text-[12px] font-medium', TONE[tone].text), icon: cn('size-3.5', TONE[tone].text) }}>{inked(children)}</Ink>
  </RNView>
)

const Picture = withUniwind(ExpoImage)

/** `src`: a path of igor's, which wants to know who asks, or a whole address. */
export const Image = ({ src, label, className }: { src: string; label: string; className?: string }) => (
  <Picture
    source={src.startsWith('/') ? { uri: host.address + src, headers: host.headers() } : { uri: src }}
    accessibilityLabel={label}
    accessible={!!label}
    contentFit="cover"
    transition={120}
    className={className}
  />
)

const STATUS = { working: { tone: 'brand', label: 'Working' }, approval: { tone: 'warning', label: 'Needs your OK' }, hands: { tone: 'warning', label: 'Needs you' } } as const

/** The assistant's picture, or its letter in a colour that comes from the name (a sparkle while it has none). */
export function Avatar({ name, src, size = 32, status }: { name: string; src?: string | null; size?: number; status?: 'idle' | keyof typeof STATUS | null }) {
  const dark = useUniwind().theme === 'dark'
  const h = hash(name.toLowerCase()) % 360
  const color = (l: number, c: number) => formatHex({ mode: 'oklch', l, c, h })
  const round = { width: size, height: size, borderRadius: size }
  const dot = status && status !== 'idle' ? STATUS[status] : null
  return (
    <RNView style={{ width: size, height: size }}>
      {src ? (
        <Picture source={{ uri: host.address + src, headers: host.headers() }} style={round} contentFit="cover" className="border border-black/5 dark:border-white/10" />
      ) : !name.trim() ? (
        <RNView style={round} className="items-center justify-center border-[1.5px] border-dashed border-brand/45 bg-brand-soft">
          <Glyph of={Sparkles} size={Math.round(size * 0.44)} className="text-brand" strokeWidth={1.75} />
        </RNView>
      ) : (
        <RNView style={{ ...round, backgroundColor: dark ? color(0.34, 0.06) : color(0.9, 0.05) }} className="items-center justify-center border border-black/5 dark:border-white/10">
          <RNText allowFontScaling={false} className="font-sans font-semibold tracking-tight" style={{ fontSize: Math.round(size * 0.42), color: dark ? color(0.9, 0.06) : color(0.42, 0.09) }}>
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

const Moving = withUniwind(Reanimated.View)
const SOFT = Easing.bezier(0.32, 0.72, 0, 1)

/** Comes in softly. */
export const Appear = ({ className, children }: Box) => (
  <Moving entering={FadeInDown.duration(220).withInitialValues({ opacity: 0, transform: [{ translateY: 6 }] })} className={box(className)}>
    {children}
  </Moving>
)

/** Opens and closes at its own height. */
export const Expand = ({ open, children }: { open: boolean; children: ReactNode }) => (
  <Reanimated.View layout={LinearTransition.duration(200).easing(SOFT)} style={{ overflow: 'hidden' }}>
    {open ? (
      <Reanimated.View entering={FadeIn.duration(200)} exiting={FadeOut.duration(120)}>
        {children}
      </Reanimated.View>
    ) : null}
  </Reanimated.View>
)
