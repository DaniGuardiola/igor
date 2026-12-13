import { DateTimePicker } from '@expo/ui/community/datetime-picker'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { FlatList, Modal, Pressable, TextInput, View as RNView, type KeyboardTypeOptions, type TextInputInstance } from 'react-native'
import { useKeyboardState } from 'react-native-keyboard-controller'
import Reanimated, { Easing, useAnimatedStyle, withTiming } from 'react-native-reanimated'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { useCSSVariable, useUniwind, withUniwind } from 'uniwind'
import { cn } from '@client/format'
import { Button, Icon, Press, Text, Words, type IconType } from './base'
import { ArrowLeft, CalendarDays, Check, ChevronDown, Eye, EyeOff } from './icons'
import { Pick, Sheet } from './sheet'

const FIELD = 'w-full rounded-xl border border-input bg-card px-3.5 text-[16px] text-foreground'
/** Only a browser puts a ring around a field. Taking it off changes the field's shadow, and with that Android moves the text. */
const ringless = (className?: string) => className?.replace('focus:ring-0', '')

interface InputProps {
  value: string
  onChange: (value: string) => void
  /** what it is, for screen readers */
  label: string
  placeholder?: string
  /** what is typed: the keyboard, capitals and corrections follow from it; name: an account, an ID */
  kind?: 'text' | 'email' | 'url' | 'number' | 'code' | 'name'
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
  const field = useRef<TextInputInstance>(null)
  const now = useRef(value)
  useEffect(() => void (now.current = value), [value])
  /** The keyboard goes, unless what was written was taken: then the next one can follow. */
  const submit = () => {
    onSubmit?.()
    requestAnimationFrame(() => now.current && field.current?.blur())
  }
  return (
    <RNView className="justify-center">
      <TextInput
        ref={field}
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
        submitBehavior="submit"
        onSubmitEditing={submit}
        className={cn(FIELD, 'min-h-12 py-2 font-sans focus:border-brand/60', kind === 'code' && 'font-mono', secret && 'pr-12', disabled && 'opacity-60', ringless(className))}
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
    className={cn(FIELD, 'min-h-24 py-3 font-sans leading-relaxed focus:border-brand/60', disabled && 'opacity-60', ringless(className))}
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

/** A field with its name above it. */
export const Field = ({ label, help, children }: { label: string; help?: string; children: ReactNode }) => (
  <RNView>
    <Text className="mb-1.5 text-[13px] font-medium">{label}</Text>
    {children}
    {help ? <Text className="mt-1.5 text-[13px] text-muted-foreground">{help}</Text> : null}
  </RNView>
)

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

const OFF = 'text-muted-foreground'
const ON = 'text-foreground'

/** Two to four things side by side, and one of them is it. */
export function Segmented<T extends string>({ value, onChange, options, label }: OneOf<T>) {
  // each is as wide as what it says, and what's left is shared
  const [places, setPlaces] = useState<Record<string, { x: number; width: number }>>({})
  const at = places[value]
  const thumb = useAnimatedStyle(() => ({ width: withTiming(at?.width ?? 0, SOFT), transform: [{ translateX: withTiming(at?.x ?? 0, SOFT) }] }))
  return (
    <RNView accessibilityRole="radiogroup" accessibilityLabel={label} className="rounded-full bg-muted p-1">
      <RNView className="flex-row">
        {at ? <Moving style={thumb} className="absolute inset-y-0 rounded-full bg-segment shadow-soft" /> : null}
        {options.map((o) => (
          <Pressable
            key={o.value}
            onLayout={({ nativeEvent: { layout } }) => setPlaces((was) => ({ ...was, [o.value]: { x: layout.x, width: layout.width } }))}
            onPress={() => onChange(o.value)}
            hitSlop={{ top: 8, bottom: 8 }}
            accessibilityRole="radio"
            accessibilityState={{ checked: o.value === value }}
            className="h-8 min-w-14 shrink grow flex-row items-center justify-center gap-1.5 px-2"
          >
            {o.icon ? <Icon of={o.icon} className={cn('size-3.5', o.value === value ? ON : OFF)} /> : null}
            <Words className={cn('shrink text-[13px] font-medium', o.value === value ? ON : OFF)}>{o.label}</Words>
          </Pressable>
        ))}
      </RNView>
    </RNView>
  )
}

const Opens = ({ label, text, icon, onPress }: { label: string; text: string; icon: IconType; onPress: () => void }) => (
  <Press onPress={onPress} label={`${label}, ${text}`} className={cn(FIELD, 'min-h-12 flex-row items-center gap-2 py-2')}>
    <Text className="min-w-0 flex-1 truncate text-[16px]">{text}</Text>
    <Icon of={icon} className="text-subtle-foreground" />
  </Press>
)

/** One of a list. */
export function Choose<T extends string>({ value, onChange, options, label }: OneOf<T>) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <Opens label={label} text={options.find((o) => o.value === value)?.label ?? ''} icon={ChevronDown} onPress={() => setOpen(true)} />
      {options.length > MANY ? (
        <Many open={open} onClose={() => setOpen(false)} label={label} value={value} onChange={onChange} options={options} />
      ) : (
        <Choices open={open} onClose={() => setOpen(false)} title={label} value={value} onChange={onChange} options={options} />
      )}
    </>
  )
}

/** more than this many are looked through by typing, and have the whole screen */
const MANY = 12
const ROW_HEIGHT = 52

function Many<T extends string>({ open, onClose, value, onChange, options, label }: OneOf<T> & { open: boolean; onClose: () => void }) {
  const insets = useSafeAreaInsets()
  const keyboard = useKeyboardState((s) => s.height)
  const [query, setQuery] = useState('')
  const words = query.toLowerCase().split(/\s+/)
  const found = options.filter((o) => words.every((w) => o.label.toLowerCase().includes(w)))
  const close = () => {
    onClose()
    setQuery('')
  }
  return (
    <Modal visible={open} statusBarTranslucent navigationBarTranslucent animationType="slide" onRequestClose={close}>
      <RNView className="flex-1 bg-background" style={{ paddingTop: insets.top }}>
        <RNView className="h-14 flex-row items-center border-b border-border pr-4 pl-1">
          <Button variant="quiet" size="icon" icon={ArrowLeft} label="Back" onPress={close} />
          <TextInput
            value={query}
            onChangeText={setQuery}
            accessibilityLabel={label}
            placeholder={label}
            placeholderTextColorClassName="accent-subtle-foreground"
            cursorColorClassName="accent-brand"
            selectionColorClassName="accent-brand/30"
            autoCorrect={false}
            className="ml-1 h-full flex-1 font-sans text-[17px] text-foreground"
          />
        </RNView>
        <FlatList
          key={query}
          data={found}
          keyExtractor={(o) => o.value}
          getItemLayout={(_, index) => ({ length: ROW_HEIGHT, offset: ROW_HEIGHT * index, index })}
          // the one that's chosen, with a few before it
          initialScrollIndex={query ? 0 : Math.max(0, options.findIndex((o) => o.value === value) - 3)}
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, keyboard) }}
          renderItem={({ item: o }) => (
            <Pressable
              onPress={() => {
                close()
                onChange(o.value)
              }}
              accessibilityRole="radio"
              accessibilityState={{ checked: o.value === value }}
              style={{ height: ROW_HEIGHT }}
              className="flex-row items-center gap-3 px-5 active:bg-accent"
            >
              <Words className="min-w-0 flex-1 text-[16px] text-foreground">{o.label}</Words>
              {o.value === value ? <Icon of={Check} className="size-[18px] text-brand-text" strokeWidth={2.5} /> : null}
            </Pressable>
          )}
        />
      </RNView>
    </Modal>
  )
}

const Choices = <T extends string>({ open, onClose, title, about, value, onChange, options }: Omit<OneOf<T>, 'label'> & { open: boolean; onClose: () => void; title: string; about?: string }) => (
  <Sheet open={open} onClose={onClose} title={title}>
    {about ? <Text className="mb-2 text-[13.5px] text-muted-foreground">{about}</Text> : null}
    {options.map((o) => (
      <Pick
        key={o.value}
        label={o.label}
        icon={o.icon}
        chosen={o.value === value}
        onPress={() => {
          onClose()
          onChange(o.value)
        }}
      />
    ))}
  </Sheet>
)

interface ChooseRowProps<T extends string> extends Pick<OneOf<T>, 'value' | 'onChange' | 'options'> {
  title: string
  /** more about it, beside the choices */
  about?: string
  /** what's chosen is worth a second look */
  warn?: boolean
  /** the same as the bigger one above it */
  isQuiet?: boolean
  /** under a bigger one */
  small?: boolean
}

/** The whole row opens the choice; what's chosen is at its end. */
export function ChooseRow<T extends string>({ title, about, value, onChange, options, warn, isQuiet, small }: ChooseRowProps<T>) {
  const [open, setOpen] = useState(false)
  const chosen = options.find((o) => o.value === value)?.label ?? ''
  return (
    <>
      <Press onPress={() => setOpen(true)} label={`${title}, ${chosen}`} className={cn('-mt-px flex-row items-center gap-3 border-t border-border py-2 pr-3 pl-4', small ? 'min-h-12' : 'min-h-14')}>
        <Text className={cn('min-w-0 flex-1', !small && 'font-medium')}>{title}</Text>
        <Text className={cn('shrink-0 text-[14px]', warn ? 'text-warning-foreground' : isQuiet ? 'text-subtle-foreground' : 'text-muted-foreground')}>{chosen}</Text>
        <Icon of={ChevronDown} className="size-3.5 text-subtle-foreground" />
      </Press>
      <Choices open={open} onClose={() => setOpen(false)} title={title} about={about} value={value} onChange={onChange} options={options} />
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
      <Button size={value ? 'sm' : 'icon-sm'} variant={value ? 'primary' : 'outline'} icon={CalendarDays} label={value ? `${label}, ${value}` : label} onPress={() => setOpen(true)}>
        {value ? day.toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' }) : undefined}
      </Button>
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
