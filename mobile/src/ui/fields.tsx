import { DateTimePicker } from '@expo/ui/community/datetime-picker'
import { useState } from 'react'
import { Pressable, TextInput, View as RNView, type KeyboardTypeOptions } from 'react-native'
import Reanimated, { Easing, useAnimatedStyle, withTiming } from 'react-native-reanimated'
import { useCSSVariable, useUniwind, withUniwind } from 'uniwind'
import { cn } from '@client/format'
import { Icon, Ink, Press, Text, type IconType } from './base'
import { CalendarDays, ChevronDown, Eye, EyeOff } from './icons'
import { Pick, Sheet } from './sheet'

const FIELD = 'w-full rounded-xl border border-input bg-card px-3.5 text-[16px] text-foreground'

interface InputProps {
  value: string
  onChange: (value: string) => void
  /** what it is, for screen readers */
  label: string
  placeholder?: string
  /** what is typed: the keyboard, capitals and corrections follow from it */
  kind?: 'text' | 'email' | 'url' | 'number' | 'code'
  /** a password or a key: hidden, unless the eye says otherwise */
  secret?: boolean
  autoFocus?: boolean
  disabled?: boolean
  onSubmit?: () => void
  className?: string
}

const KEYBOARD: Partial<Record<NonNullable<InputProps['kind']>, KeyboardTypeOptions>> = { email: 'email-address', url: 'url', number: 'number-pad' }

export function Input({ value, onChange, label, placeholder, kind = 'text', secret, autoFocus, disabled, onSubmit, className }: InputProps) {
  const [shown, setShown] = useState(false)
  const words = kind === 'text' && !secret
  return (
    <RNView className="justify-center">
      <TextInput
        value={value}
        onChangeText={onChange}
        accessibilityLabel={label}
        placeholder={placeholder}
        placeholderTextColorClassName="accent-subtle-foreground"
        cursorColorClassName="accent-brand"
        selectionColorClassName="accent-brand/30"
        keyboardType={KEYBOARD[kind]}
        autoCapitalize={words ? 'sentences' : 'none'}
        autoCorrect={words}
        secureTextEntry={secret && !shown}
        autoFocus={autoFocus}
        editable={!disabled}
        onSubmitEditing={onSubmit}
        className={cn(FIELD, 'min-h-12 py-2 font-sans focus:border-brand/60', kind === 'code' && 'font-mono', secret && 'pr-12', disabled && 'opacity-60', className)}
      />
      {secret ? (
        <Press onPress={() => setShown(!shown)} label={shown ? 'Hide' : 'Show'} className="absolute right-0 size-12 items-center justify-center">
          <Icon of={shown ? EyeOff : Eye} className="text-subtle-foreground" />
        </Press>
      ) : null}
    </RNView>
  )
}

export const TextArea = ({ value, onChange, label, placeholder, autoFocus, disabled, className }: Omit<InputProps, 'kind' | 'secret' | 'onSubmit'>) => (
  <TextInput
    multiline
    value={value}
    onChangeText={onChange}
    accessibilityLabel={label}
    placeholder={placeholder}
    placeholderTextColorClassName="accent-subtle-foreground"
    cursorColorClassName="accent-brand"
    selectionColorClassName="accent-brand/30"
    autoFocus={autoFocus}
    editable={!disabled}
    textAlignVertical="top"
    className={cn(FIELD, 'min-h-24 py-3 font-sans leading-relaxed focus:border-brand/60', disabled && 'opacity-60', className)}
  />
)

const Moving = withUniwind(Reanimated.View)
const SOFT = { duration: 200, easing: Easing.bezier(0.32, 0.72, 0, 1) }

export function Switch({ checked, onChange, label, disabled }: { checked: boolean; onChange: (checked: boolean) => void; label: string; disabled?: boolean }) {
  const slide = useAnimatedStyle(() => ({ transform: [{ translateX: withTiming(checked ? 16 : 0, SOFT) }] }))
  return (
    <Pressable
      onPress={() => onChange(!checked)}
      disabled={disabled}
      hitSlop={14}
      accessibilityRole="switch"
      accessibilityLabel={label}
      accessibilityState={{ checked, disabled }}
      className={cn('h-[22px] w-[38px] rounded-full p-[2px]', checked ? 'bg-success' : 'bg-border-strong', disabled && 'opacity-50')}
    >
      <Moving style={slide} className="size-[18px] rounded-full bg-white shadow-soft" />
    </Pressable>
  )
}

interface Option<T extends string> {
  value: T
  label: string
  icon?: IconType
}
interface OneOf<T extends string> {
  value: T
  onChange: (value: T) => void
  options: Option<T>[]
  label: string
}

const OFF = { text: 'text-[13px] font-medium text-muted-foreground', icon: 'size-3.5 text-muted-foreground' }
const ON = { text: 'text-[13px] font-medium text-foreground', icon: 'size-3.5 text-foreground' }

/** Two to four things side by side, and one of them is it. */
export function Segmented<T extends string>({ value, onChange, options, label }: OneOf<T>) {
  const [width, setWidth] = useState(0)
  const each = width / options.length
  const at = options.findIndex((o) => o.value === value)
  const slide = useAnimatedStyle(() => ({ transform: [{ translateX: withTiming(at * each, SOFT) }] }))
  return (
    <RNView accessibilityRole="radiogroup" accessibilityLabel={label} className="rounded-full bg-muted p-1">
      <RNView className="flex-row" onLayout={(e) => setWidth(e.nativeEvent.layout.width)}>
        {width ? <Moving style={[{ width: each }, slide]} className="absolute inset-y-0 rounded-full bg-card shadow-soft" /> : null}
        {options.map((o) => (
          <Pressable
            key={o.value}
            onPress={() => onChange(o.value)}
            hitSlop={{ top: 8, bottom: 8 }}
            accessibilityRole="radio"
            accessibilityState={{ checked: o.value === value }}
            className="h-8 flex-1 flex-row items-center justify-center gap-1.5 px-2"
          >
            <Ink value={o.value === value ? ON : OFF}>
              {o.icon ? <Icon of={o.icon} /> : null}
              <Text className="shrink truncate">{o.label}</Text>
            </Ink>
          </Pressable>
        ))}
      </RNView>
    </RNView>
  )
}

const Field = ({ label, text, icon, onPress, faint }: { label: string; text: string; icon: IconType; onPress: () => void; faint?: boolean }) => (
  <Press onPress={onPress} label={`${label}, ${text}`} className={cn(FIELD, 'min-h-12 flex-row items-center gap-2 py-2')}>
    <Text className={cn('min-w-0 flex-1 truncate text-[16px]', faint && 'text-subtle-foreground')}>{text}</Text>
    <Icon of={icon} className="text-subtle-foreground" />
  </Press>
)

/** One of a list. */
export function Choose<T extends string>({ value, onChange, options, label }: OneOf<T>) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <Field label={label} text={options.find((o) => o.value === value)?.label ?? ''} icon={ChevronDown} onPress={() => setOpen(true)} />
      <Sheet open={open} onClose={() => setOpen(false)} title={label}>
        {options.map((o) => (
          <Pick
            key={o.value}
            label={o.label}
            icon={o.icon}
            chosen={o.value === value}
            onPress={() => {
              setOpen(false)
              onChange(o.value)
            }}
          />
        ))}
      </Sheet>
    </>
  )
}

const pad = (n: number) => String(n).padStart(2, '0')

/** A day, as `2026-12-13`; '' is none. */
export function DatePick({ value, onChange, label }: { value: string; onChange: (day: string) => void; label: string }) {
  const [open, setOpen] = useState(false)
  const dark = useUniwind().theme === 'dark'
  const brand = useCSSVariable('--color-brand') as string
  const day = value ? new Date(`${value}T00:00`) : new Date()
  return (
    <>
      <Field
        label={label}
        text={value ? day.toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' }) : label}
        faint={!value}
        icon={CalendarDays}
        onPress={() => setOpen(true)}
      />
      {open ? (
        <DateTimePicker
          style={{ position: 'absolute' }}
          value={day}
          accentColor={brand}
          themeVariant={dark ? 'dark' : 'light'}
          onDismiss={() => setOpen(false)}
          onValueChange={(_, d) => {
            setOpen(false)
            onChange(`${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`)
          }}
        />
      ) : null}
    </>
  )
}
