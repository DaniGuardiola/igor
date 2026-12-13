// What's typed and chosen in a screen. The phone's are in mobile/src/ui/fields.tsx.
import { Check } from 'lucide-react'
import { useId, type ChangeEvent, type KeyboardEvent, type ReactNode } from 'react'
import { cn } from '@client/format'
import { LIST } from '@screens/look'
import type { IconType } from './index'
import { fieldClass, SecretInput, Select, Input as WebInput } from './input'
import { ROW, RowText } from './page'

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

const KEYBOARD = { text: undefined, email: 'email', url: 'url', number: 'numeric', code: undefined } as const

export function Input({ onChange, label, kind = 'text', secret, onSubmit, className, ...props }: InputProps) {
  const words = kind === 'text' && !secret
  const all = {
    ...props,
    'aria-label': label,
    onChange: (e: ChangeEvent<HTMLInputElement>) => onChange(e.target.value),
    onKeyDown: (e: KeyboardEvent) => {
      if (e.key !== 'Enter' || e.nativeEvent.isComposing || !onSubmit) return
      e.preventDefault()
      onSubmit()
    },
    inputMode: KEYBOARD[kind],
    autoComplete: 'off',
    ...(words ? {} : { autoCapitalize: 'none', autoCorrect: 'off', spellCheck: false }),
    className: cn(kind === 'code' && 'font-mono', className),
  }
  return secret ? <SecretInput {...all} label={label.toLowerCase()} /> : <WebInput {...all} />
}

/** As high as its text. */
export function TextArea({ value, onChange, label, className, ...props }: Omit<InputProps, 'kind' | 'secret' | 'onSubmit'>) {
  const look = cn(fieldClass, 'col-start-1 row-start-1 min-h-24 py-3 leading-relaxed', className)
  return (
    <div className="grid">
      <div aria-hidden="true" className={cn(look, 'invisible break-words whitespace-pre-wrap')}>
        {value}{' '}
      </div>
      <textarea aria-label={label} value={value} onChange={(e) => onChange(e.target.value)} className={cn(look, 'resize-none overflow-hidden')} {...props} />
    </div>
  )
}

interface Option<T extends string> {
  value: T
  label: string
}
interface OneOf<T extends string, O extends Option<T>> {
  value: T
  onChange: (value: T) => void
  options: O[]
  label: string
}

/** One of a list. */
export function Choose<T extends string>({ value, onChange, options, label }: OneOf<T, Option<T> & { icon?: IconType }>) {
  return (
    <Select aria-label={label} value={value} onChange={(e) => onChange(e.target.value as T)}>
      {options.map((o) => (
        <option key={o.value} value={o.value}>
          {o.label}
        </option>
      ))}
    </Select>
  )
}

/** One of a few that have something to say. */
export function Options<T extends string>({ value, onChange, options, label }: OneOf<T, Option<T> & { detail?: string; icon?: ReactNode }>) {
  const name = useId()
  return (
    <div role="radiogroup" aria-label={label} className={LIST}>
      {options.map((o) => (
        <label key={o.value} className={cn(ROW, 'cursor-pointer transition-colors hover:bg-accent/50 has-focus-visible:ring-[3px] has-focus-visible:ring-ring has-focus-visible:ring-inset')}>
          {/* a click, not a change: the one that's chosen can be pressed, too */}
          <input type="radio" name={name} checked={o.value === value} onClick={() => onChange(o.value)} readOnly className="sr-only" />
          {o.icon}
          <RowText title={o.label} detail={o.detail} />
          <Check className={cn('size-[18px] shrink-0 text-brand-text transition-opacity duration-150', o.value !== value && 'opacity-0')} strokeWidth={2.5} />
        </label>
      ))}
    </div>
  )
}
