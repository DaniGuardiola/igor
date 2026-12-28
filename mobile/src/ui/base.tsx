import { createContext, useContext, useEffect, useState, type ComponentType, type ReactNode } from 'react'
import { Animated, Pressable, ScrollView, Text as RNText, useWindowDimensions, View as RNView, type Role } from 'react-native'
import Reanimated, { Easing, FadeIn, FadeOut, LinearTransition, useReducedMotion, ZoomIn } from 'react-native-reanimated'
import { withUniwind } from 'uniwind'
import { cn } from '@client/format'
import { buttonBox, buttonText, tones, type ButtonLook, type Tone } from '@screens/look'
import type { ChatFile } from '../files'
import { haptic, openWeb } from './actions'

export interface Box {
  className?: string
  children?: ReactNode
  /** what a screen reader says */
  label?: string
}

/** A border has igor's colour unless it says another, as in the browser. */
export const box = (className?: string) => (className?.includes('border') ? cn('border-border', className) : className)

/** In a bubble, what's set apart has other colours (./markdown.tsx), as in web/prose.css. */
export const InBubble = createContext(false)

export const View = ({ className, children, label, role }: Box & { role?: Extract<Role, 'list' | 'listitem' | 'group' | 'status' | 'alert' | 'img'> }) => (
  <RNView className={box(className)} aria-label={label} role={role} accessible={role === 'img' || undefined}>
    {className?.includes('bg-bubble') ? <InBubble value>{children}</InBubble> : children}
  </RNView>
)

/** Padding goes on what scrolls: on the box itself Android cuts the end off. */
const INSIDE = /^(p[xytblr]?|gap(-[xy])?)-/

export function Scroll({ className, children, label }: Box) {
  const words = className?.split(/\s+/).filter(Boolean) ?? []
  return (
    <ScrollView
      className={box(words.filter((w) => !INSIDE.test(w)).join(' '))}
      contentContainerClassName={words.filter((w) => INSIDE.test(w)).join(' ')}
      accessibilityLabel={label}
      nestedScrollEnabled
      keyboardShouldPersistTaps="handled"
    >
      {children}
    </ScrollView>
  )
}

const InText = createContext(false)
/** how high a line of a message is (./markdown.tsx) */
export const LINE = 26

/** A browser's lines are 1.5 high unless the class says otherwise. Inter's own height is what "tight" means, and that never cuts a letter when the phone's text is large. */
const OWN_LEADING = /(^| )(leading-|text-(xs|sm|base|lg|\d?xl)( |$))/

const linesOf = (className = '') => (/(^| )truncate( |$)/.test(className) ? 1 : Number(/(?:^| )line-clamp-(\d)/.exec(className)?.[1]) || undefined)

export function Text({ className, children, label, heading }: Box & { heading?: boolean }) {
  const inside = useContext(InText)
  const look = inside ? className : cn('font-sans text-[15px] text-foreground', className)
  return (
    <InText value>
      <RNText
        numberOfLines={linesOf(className)}
        accessibilityLabel={label}
        accessibilityRole={heading ? 'header' : undefined}
        className={inside || OWN_LEADING.test(look ?? '') ? look?.replace('leading-tight', '') : `${look} leading-normal`}
      >
        {children}
      </RNText>
    </InText>
  )
}

/** Words in something that keeps its height: they grow with the phone's text size only as far as there is room. */
export const Words = ({ className, children }: { className: string; children: string }) => (
  <RNText numberOfLines={1} maxFontSizeMultiplier={1.2} className={cn('font-sans leading-normal', className)}>
    {children}
  </RNText>
)

/** What a finger held on a message does; on one of its files, that's for the file. */
export const Hold = createContext<((file: ChatFile | null) => void) | null>(null)
export const HOLD = 350

interface PressProps extends Box {
  onPress?: () => void
  onLongPress?: () => void
  disabled?: boolean
  expanded?: boolean
  checked?: boolean
}

export function Press({ className, children, label, onPress, onLongPress, disabled, expanded, checked }: PressProps) {
  // what's pressed in a message doesn't take its long press away
  const hold = useContext(Hold)
  return (
    <Pressable
      onPress={onPress}
      onLongPress={onLongPress ?? (hold ? () => hold(null) : undefined)}
      delayLongPress={HOLD}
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
}

export type IconType = ComponentType<{ size?: number; color?: string; strokeWidth?: number }>

export const Glyph = withUniwind(
  ({ of: Of, size, color, strokeWidth }: { of: IconType; size?: number; color?: string; strokeWidth: number }) => <Of size={size} color={color} strokeWidth={strokeWidth} />,
  {
    size: { fromClassName: 'className', styleProperty: 'width' },
    color: { fromClassName: 'className', styleProperty: 'color' },
  },
)

export const Icon = ({ of, className, strokeWidth = 1.75 }: { of: IconType; className?: string; strokeWidth?: number }) => (
  <Glyph of={of} className={cn('size-4 text-foreground', className)} strokeWidth={strokeWidth} />
)

/** Goes on for ever. React Native's own driver, so a busy answer doesn't stop it; still when the phone is set to less motion. */
function useLoop(duration: number) {
  const still = useReducedMotion()
  const [at] = useState(() => new Animated.Value(0))
  useEffect(() => {
    if (still) return
    const loop = Animated.loop(Animated.timing(at, { toValue: 1, duration, easing: Easing.linear, useNativeDriver: true }))
    loop.start()
    return () => loop.stop()
  }, [at, duration, still])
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

export const Spinner = ({ className }: { className?: string }) => <Ring className={cn('size-4 text-muted-foreground', className)} />

/** A line about something that is still going on. */
export function Working({ className, children }: Box) {
  const at = useLoop(2200)
  return (
    <Animated.View style={{ flexShrink: 1, opacity: pulse(at, 1, 0.55) }}>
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

const ICON_IN = { xs: 'size-3.5', sm: 'size-4', md: 'size-4', lg: 'size-[18px]', icon: 'size-[18px]', 'icon-sm': 'size-4', 'icon-xs': 'size-3.5' }

interface ButtonProps extends ButtonLook {
  icon?: IconType
  children?: string
  /** what it does, when it's only an icon */
  label?: string
  onPress?: () => void
  /** a page on the web that it opens */
  href?: string
  /** for the browser, where Enter presses it */
  leads?: boolean
  /** one of several, and whether it's this one */
  pressed?: boolean
  loading?: boolean
  disabled?: boolean
}

export function Button({ variant, size, icon, children, label, onPress, href, pressed, loading, disabled }: ButtonProps) {
  const text = buttonText({ variant, size })
  const off = disabled || loading
  const press = () => {
    if (href) void openWeb(href)
    onPress?.()
  }
  return (
    <Pressable
      onPress={press}
      disabled={off}
      hitSlop={8}
      accessibilityRole={href ? 'link' : 'button'}
      accessibilityLabel={label}
      accessibilityState={{ disabled: off, busy: loading, selected: pressed }}
      className={cn(buttonBox({ variant, size }), 'max-w-full active:opacity-80', off && 'opacity-45')}
    >
      {loading ? <Spinner className={cn(text, 'size-4')} /> : null}
      {icon && !(loading && !children) ? <Icon of={icon} className={cn(text, ICON_IN[size ?? 'md'])} strokeWidth={children ? 2.25 : 1.75} /> : null}
      {children ? <Words className={cn(text, 'shrink truncate')}>{children}</Words> : null}
    </Pressable>
  )
}

function Pulse({ children }: { children: ReactNode }) {
  const at = useLoop(1600)
  return <Animated.View style={{ opacity: pulse(at, 1, 0.45), transform: [{ scale: pulse(at, 1, 0.8) }] }}>{children}</Animated.View>
}

/** How loud something was, 0 to 1, the newest last. */
export const Bars = ({ levels }: { levels: number[] }) => (
  <RNView className="h-6 shrink-0 flex-row items-center gap-[3px]" importantForAccessibility="no-hide-descendants">
    {levels.map((level, i) => (
      <RNView key={i} className="w-[3px] rounded-full bg-brand" style={{ height: 4 + level * 20 }} />
    ))}
  </RNView>
)

/** Something is on for as long as it's held down. */
export const HoldButton = ({ children, held, onHold, disabled }: { children: string; held: boolean; onHold: (on: boolean) => void; disabled?: boolean }) => (
  <Pressable
    disabled={disabled}
    onPressIn={() => {
      haptic()
      onHold(true)
    }}
    onPressOut={() => onHold(false)}
    // a finger that moves while they speak still holds it
    pressRetentionOffset={400}
    accessibilityRole="button"
    accessibilityState={{ selected: held, disabled }}
    className={cn('h-12 w-full items-center justify-center rounded-2xl', held ? 'bg-brand' : 'bg-secondary', disabled && 'opacity-50')}
  >
    <Words className={cn('text-[14px] font-medium', held ? 'text-brand-foreground' : 'text-secondary-foreground')}>{children}</Words>
  </Pressable>
)

export function Dot({ tone, pulse: pulses, className, label }: { tone: Tone; pulse?: boolean; className?: string; label?: string }) {
  const dot = <RNView accessibilityLabel={label} className={cn('size-2 rounded-full', tones[tone].dot, className)} />
  return pulses ? <Pulse>{dot}</Pulse> : dot
}

export const Pill = ({ tone = 'neutral', dot, pulse: pulses, children }: { tone?: Tone; dot?: boolean; pulse?: boolean; children: string }) => (
  <RNView className={cn('h-6 flex-row items-center gap-1.5 self-start rounded-full px-2.5', tones[tone].box)}>
    {dot ? <Dot tone={tone} pulse={pulses} className="size-1.5" /> : null}
    <Words className={cn('text-[12px] font-medium', tones[tone].text)}>{children}</Words>
  </RNView>
)

const Moving = withUniwind(Reanimated.View)
const SOFT = Easing.bezier(0.32, 0.72, 0, 1)

const Soft = withUniwind(Animated.View)

/** Comes in softly. Not with Reanimated's `entering`: in a list on a screen that is just opening it sometimes never ends, and what it was for stays unseen. */
export function Appear({ className, children, label, role }: Parameters<typeof View>[0]) {
  const still = useReducedMotion()
  const [at] = useState(() => new Animated.Value(still ? 1 : 0))
  useEffect(() => Animated.timing(at, { toValue: 1, duration: 220, easing: Easing.out(Easing.quad), useNativeDriver: true }).start(), [at])
  return (
    <Soft aria-label={label} role={role} className={box(className)} style={{ opacity: at, transform: [{ translateY: at.interpolate({ inputRange: [0, 1], outputRange: [6, 0] }) }] }}>
      {children}
    </Soft>
  )
}

/** A step comes in where the last one was. */
export const Fading = ({ id, children }: { id: string | number; children: ReactNode }) => <Appear key={id}>{children}</Appear>

/** Lands where it is; the `order`th of several, after the ones before it. */
export const Pop = ({ order = 0, className, children }: { order?: number; className?: string; children: ReactNode }) => (
  <Moving
    entering={ZoomIn.springify()
      .mass(1)
      .stiffness(420)
      .damping(24)
      .delay(order * 50)}
    className={className}
  >
    {children}
  </Moving>
)

/** The same picture in two places. Here the new one is just there. */
export const Glide = ({ children }: { id: string; children: ReactNode }) => <RNView className="self-start">{children}</RNView>

/** How far along it is, from 0 to 1. */
export const Progress = ({ value, label }: { value: number; label: string }) => (
  <RNView
    accessibilityRole="progressbar"
    accessibilityLabel={label}
    accessibilityValue={{ min: 0, max: 100, now: Math.round(value * 100) }}
    className="h-1.5 w-full overflow-hidden rounded-full bg-muted"
  >
    <RNView className="h-full rounded-full bg-brand" style={{ width: `${value * 100}%` }} />
  </RNView>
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

/** What's longer is cut there, until the rest is asked for. */
export function Fold({ height, children }: { height: number; children: ReactNode }) {
  const [whole, setWhole] = useState(0)
  const [open, setOpen] = useState(false)
  // a line more isn't worth a button
  const isLong = whole > height + 30
  return (
    <>
      {/* "scroll" cuts like "hidden", but lets what's inside be as high as it is */}
      <RNView style={[{ overflow: 'scroll' }, isLong && !open ? { height } : null]}>
        <RNView onLayout={(e) => setWhole(e.nativeEvent.layout.height)}>{children}</RNView>
      </RNView>
      {isLong ? (
        <Press onPress={() => setOpen((o) => !o)} expanded={open} className="mt-1.5 self-start">
          <Text className="text-[13px] font-medium text-muted-foreground">{open ? 'Show less' : 'Show all'}</Text>
        </Press>
      ) : null}
    </>
  )
}

/** Somebody is about to say something: as high as a line of what they write. */
export function Typing() {
  const at = useLoop(1200)
  const { fontScale } = useWindowDimensions()
  return (
    <RNView style={{ height: LINE * fontScale }} className="flex-row items-center gap-1" importantForAccessibility="no-hide-descendants">
      {[0.1, 0.25, 0.4].map((from) => (
        <Animated.View
          key={from}
          style={{
            opacity: at.interpolate({ inputRange: [from - 0.1, from + 0.1, from + 0.3], outputRange: [0.35, 1, 0.35], extrapolate: 'clamp' }),
            transform: [{ translateY: at.interpolate({ inputRange: [from - 0.1, from + 0.1, from + 0.3], outputRange: [0, -3, 0], extrapolate: 'clamp' }) }],
          }}
        >
          <RNView className="size-1.5 rounded-full bg-muted-foreground" />
        </Animated.View>
      ))}
    </RNView>
  )
}
