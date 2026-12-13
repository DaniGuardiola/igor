import { Tooltip } from '@web/components/ui/tooltip'
// The "how it runs" editor of the owner's own plugins (an MCP server from npm, on igor's machine or at a web address), and what
// a test of it says. Adding one takes one field (own-plugin.tsx).
import { CheckCircle2, Eye, EyeOff, Globe, Package, Plus, SquareTerminal, X, XCircle } from 'lucide-react'
import { useEffect, useId, useRef, useState } from 'react'
import { fromNpx, npmPackage } from '@shared/npm'
import type { ConnectorTestResult, CustomTransport } from '@shared/types'
import { Button } from '@web/components/ui/button'
import { Hint, Input, Label, Textarea } from '@web/components/ui/input'
import type { IconType } from '@web/components/ui'
import { Segmented } from '@web/components/ui/segmented'
import { api, humanError, type ConnectorTestInput } from '@client/api'
import { looksLikeJson, parseSetupJson, splitCommandLine, type PastedSetup } from '@client/connector-paste'
import { joinArgs, quoteArg, splitArgs } from '@client/shell-args'
import { cn } from '@client/format'

export interface KvRow {
  id: string
  key: string
  value: string
  /** a value is saved on the server (we never see it); an empty value means "keep it" */
  saved: boolean
}

export interface TransportDraft {
  kind: CustomTransport['kind']
  package: string
  command: string
  /** of the package or the command (and so is env) */
  args: string
  env: KvRow[]
  url: string
  headers: KvRow[]
}

let rowSeq = 0
const newRow = (key = '', saved = false): KvRow => ({ id: `kv${++rowSeq}`, key, value: '', saved })

export function draftFromTransport(t: CustomTransport | null): TransportDraft {
  const base: TransportDraft = { kind: 'npm', package: '', command: '', args: '', env: [], url: '', headers: [] }
  if (!t) return base
  if (t.kind === 'command') {
    // the Command field reads like a shell word (quoted when it has spaces), so a pasted line can be split
    return { ...base, kind: 'command', command: quoteArg(t.command), args: joinArgs(t.args), env: Object.keys(t.env).map((k) => newRow(k, true)) }
  }
  if (t.kind === 'npm') return { ...base, kind: 'npm', package: t.package, args: joinArgs(t.args), env: Object.keys(t.env).map((k) => newRow(k, true)) }
  return { ...base, kind: 'url', url: t.url, headers: Object.keys(t.headers).map((k) => newRow(k, true)) }
}

/** Compare drafts without the row ids (they change on every load). */
export function draftSignature(d: TransportDraft): string {
  const rows = (r: KvRow[]) => r.map((x) => [x.key, x.value, x.saved])
  return JSON.stringify(d.kind === 'url' ? [d.kind, d.url, rows(d.headers)] : [d.kind, d.kind === 'npm' ? d.package : d.command, d.args, rows(d.env)])
}

const ENV_KEY = /^[A-Za-z_][A-Za-z0-9_]*$/
/** an HTTP header name: the RFC 9110 token characters (the server checks the same set, custom.ts) */
const HEADER_KEY = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/

function rowsToRecord(rows: KvRow[], what: 'variable' | 'header'): { record: Record<string, string | null>; error: string | null } {
  const record: Record<string, string | null> = {}
  for (const r of rows) {
    const key = r.key.trim()
    if (!key && !r.value) continue
    if (!key) return { record, error: `Give every ${what} a name.` }
    if (!(what === 'variable' ? ENV_KEY : HEADER_KEY).test(key)) {
      return {
        record,
        error: what === 'variable' ? `“${key}” can only use letters, numbers and _.` : `“${key}” isn’t a valid header name.`,
      }
    }
    if (key in record) return { record, error: `“${key}” is listed twice.` }
    record[key] = r.saved && r.value === '' ? null : r.value
  }
  return { record, error: null }
}

/** add pasted name/value pairs to the rows: a name already listed gets the new value */
function mergeRows(rows: KvRow[], pairs: [string, string][]): KvRow[] {
  const out = rows.filter((r) => r.key.trim() || r.value)
  for (const [k, v] of pairs) {
    const i = out.findIndex((r) => r.key.trim() === k)
    if (i >= 0) out[i] = { ...out[i], value: v }
    else out.push({ ...newRow(k), value: v })
  }
  return out
}

/** what was pasted, in the form that fits it; from the npm tab an npx line becomes its package */
function applySetup(d: TransportDraft, p: PastedSetup): TransportDraft {
  if (p.kind === 'url') return { ...d, kind: 'url', url: p.url, headers: mergeRows(d.headers, p.headers) }
  const env = mergeRows(d.env, p.env)
  const npm = d.kind === 'npm' ? fromNpx(p.command, p.args) : null
  if (npm) return { ...d, package: npm.package, args: joinArgs(npm.args), env }
  return { ...d, kind: 'command', command: quoteArg(p.command), args: joinArgs(p.args), env }
}

/**
 * Sort out what was pasted into Command or Package: a JSON setup block fills the whole form, a full command line is split into its fields, a link to a package becomes its name.
 * `error`: a setup block we can't use, said plainly.
 */
export function tidyDraft(d: TransportDraft): { draft: TransportDraft; error: string | null } {
  const as = (draft: TransportDraft) => ({ draft, error: null })
  if (d.kind === 'url') return as(d)
  const text = d.kind === 'npm' ? d.package : d.command
  if (looksLikeJson(text)) {
    const p = parseSetupJson(text)
    if (p && 'error' in p) return { draft: d, error: p.error }
    if (p) return as(applySetup(d.kind === 'npm' ? { ...d, package: '' } : d, p))
  }
  const pkg = d.kind === 'npm' ? npmPackage(text) : null
  if (pkg) return as(pkg === d.package ? d : { ...d, package: pkg })
  const line = splitCommandLine(text)
  if (!line || 'error' in line) return as(d)
  const { args } = line
  if (d.kind === 'npm') {
    // "@scope/server --flag": the package and its arguments
    const first = npmPackage(line.program)
    if (!fromNpx(line.program, args) && first && !line.env.length && first.startsWith('@')) return as({ ...d, package: first, args: withArgs(args, d.args) })
    return as(applySetup({ ...d, package: '' }, { kind: 'command', name: null, command: line.program, args, env: line.env }))
  }
  return as({ ...d, command: quoteArg(line.program), args: withArgs(args, d.args), env: mergeRows(d.env, line.env) })
}

const withArgs = (pasted: string[], typed: string) => [joinArgs(pasted), typed.trim()].filter(Boolean).join(' ')

/** The transport to send, or a plain-language reason it isn't ready yet. */
export function transportFromDraft(input: TransportDraft): { transport: CustomTransport | null; error: string | null } {
  // the same tidying as on paste/blur, so pressing Enter right after pasting a whole line works too
  const { draft: d, error: pasteError } = tidyDraft(input)
  if (pasteError) return { transport: null, error: pasteError }
  if (d.kind !== 'url') {
    const word = splitArgs(d.kind === 'npm' ? '' : d.command)
    if (word.error) return { transport: null, error: `Command: ${word.error}` }
    const command = (word.args[0] ?? '').trim()
    const pkg = npmPackage(d.package)
    if (d.kind === 'npm' && !pkg) return { transport: null, error: d.package.trim() ? 'That isn’t the name of an npm package.' : 'Type the name of the package.' }
    if (d.kind === 'command' && !command) return { transport: null, error: 'Type the command to run.' }
    const split = splitArgs(d.args)
    if (split.error) return { transport: null, error: split.error }
    const env = rowsToRecord(d.env, 'variable')
    if (env.error) return { transport: null, error: env.error }
    const rest = { args: split.args, env: env.record }
    return { transport: d.kind === 'npm' ? { kind: 'npm', package: pkg!, ...rest } : { kind: 'command', command, ...rest }, error: null }
  }
  const url = d.url.trim()
  if (!url) return { transport: null, error: 'Type the web address.' }
  try {
    const u = new URL(url)
    if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('protocol')
  } catch {
    return { transport: null, error: 'That web address should start with https://' }
  }
  const headers = rowsToRecord(d.headers, 'header')
  if (headers.error) return { transport: null, error: headers.error }
  return { transport: { kind: 'url', url, headers: headers.record }, error: null }
}

const KINDS: { value: CustomTransport['kind']; label: string; icon: IconType }[] = [
  { value: 'npm', label: 'From npm', icon: Package },
  { value: 'command', label: 'Command', icon: SquareTerminal },
  { value: 'url', label: 'Web address', icon: Globe },
]

export function TransportEditor({ value, onChange }: { value: TransportDraft; onChange: (d: TransportDraft) => void }) {
  const id = useId()
  const set = <K extends keyof TransportDraft>(k: K, v: TransportDraft[K]) => onChange({ ...value, [k]: v })
  const argsError = value.kind !== 'url' ? splitArgs(value.args).error : null
  const pasteError = tidyDraft(value).error

  // People paste the whole line, or the JSON block, from a README into "Command" or "Package": sort it
  // out right away (and again on blur, for typing).
  const tidy = (d: TransportDraft) => {
    const t = tidyDraft(d)
    if (t.error) return false
    if (t.draft === d) return false
    onChange(t.draft)
    return true
  }
  const onPaste = (e: React.ClipboardEvent<HTMLInputElement>) => {
    const el = e.currentTarget
    const text = e.clipboardData.getData('text')
    // only when the paste replaces the whole field (or it was empty)
    if (!text || el.selectionStart !== 0 || el.selectionEnd !== el.value.length) return
    if (value.kind === 'url' && !looksLikeJson(text)) return
    if (tidy(value.kind === 'npm' ? { ...value, package: text } : { ...value, kind: 'command', command: text })) e.preventDefault()
  }

  return (
    <div className="space-y-4">
      <div>
        <p className="mb-1.5 text-[13px] font-medium">How it runs</p>
        <Segmented label="How it runs" value={value.kind} onChange={(v) => set('kind', v)} options={KINDS} className="flex w-full max-sm:[&_button]:px-2" />
      </div>

      {value.kind !== 'url' ? (
        <>
          <div>
            <Label htmlFor={`${id}-cmd`}>{value.kind === 'npm' ? 'Package' : 'Command'}</Label>
            <Input
              key={value.kind}
              id={`${id}-cmd`}
              value={value.kind === 'npm' ? value.package : value.command}
              onChange={(e) => set(value.kind === 'npm' ? 'package' : 'command', e.target.value)}
              onPaste={onPaste}
              onBlur={() => tidy(value)}
              placeholder={value.kind === 'npm' ? '@modelcontextprotocol/server-everything' : 'npx'}
              autoCapitalize="off"
              autoCorrect="off"
              spellCheck={false}
              aria-invalid={!!pasteError || undefined}
              aria-describedby={pasteError ? `${id}-cmd-hint` : undefined}
              className={cn('font-mono sm:text-[14px]', pasteError && 'border-destructive/60')}
            />
            {pasteError ? (
              <Hint id={`${id}-cmd-hint`} className="text-destructive">
                {pasteError}
              </Hint>
            ) : null}
          </div>
          <div>
            <Label htmlFor={`${id}-args`}>Arguments</Label>
            <Textarea
              id={`${id}-args`}
              rows={1}
              value={value.args}
              onChange={(e) => set('args', e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && e.preventDefault()}
              placeholder={value.kind === 'npm' ? '--readonly' : '-y @modelcontextprotocol/server-everything'}
              autoCapitalize="off"
              autoCorrect="off"
              spellCheck={false}
              aria-invalid={!!argsError || undefined}
              aria-describedby={argsError ? `${id}-args-hint` : undefined}
              className={cn('field-sizing-content min-h-11 py-2.5 font-mono leading-snug break-words sm:text-[14px]', argsError && 'border-destructive/60')}
            />
            {argsError ? (
              <Hint id={`${id}-args-hint`} className="text-destructive">
                {argsError}
              </Hint>
            ) : null}
          </div>
          <KeyValueRows label="Environment variables" addLabel="Add variable" keyPlaceholder="API_KEY" rows={value.env} onChange={(rows) => set('env', rows)} />
        </>
      ) : (
        <>
          <div>
            <Label htmlFor={`${id}-url`}>Web address</Label>
            <Input
              id={`${id}-url`}
              type="url"
              inputMode="url"
              value={value.url}
              onChange={(e) => set('url', e.target.value)}
              onPaste={onPaste}
              placeholder="https://example.com/mcp"
              autoCapitalize="off"
              autoCorrect="off"
              spellCheck={false}
              className="font-mono sm:text-[14px]"
            />
          </div>
          <KeyValueRows label="Headers" addLabel="Add header" keyPlaceholder="Authorization" rows={value.headers} onChange={(rows) => set('headers', rows)} />
        </>
      )}
    </div>
  )
}

function KeyValueRows({ label, addLabel, keyPlaceholder, rows, onChange }: { label: string; addLabel: string; keyPlaceholder: string; rows: KvRow[]; onChange: (rows: KvRow[]) => void }) {
  const update = (rid: string, patch: Partial<KvRow>) => onChange(rows.map((r) => (r.id === rid ? { ...r, ...patch } : r)))
  // what you type can be shown to check it; a saved value is never sent here, so there's nothing to reveal
  const [shown, setShown] = useState<Set<string>>(() => new Set())
  const toggleShown = (rid: string) =>
    setShown((s) => {
      const next = new Set(s)
      if (next.has(rid)) next.delete(rid)
      else next.add(rid)
      return next
    })
  return (
    <fieldset>
      <legend className="mb-1.5 block text-[13px] font-medium">{label}</legend>
      {rows.length > 0 ? (
        <ul className="space-y-2">
          {rows.map((r, i) => (
            <li key={r.id} className="flex items-center gap-2">
              <Input
                aria-label={`${label}: name ${i + 1}`}
                value={r.key}
                readOnly={r.saved}
                onChange={(e) => update(r.id, { key: e.target.value })}
                placeholder={keyPlaceholder}
                autoCapitalize="off"
                autoCorrect="off"
                spellCheck={false}
                className={cn('h-10 min-w-0 flex-1 font-mono sm:text-[13.5px]', r.saved && 'bg-muted/60 text-foreground/80 focus:ring-0')}
              />
              <div className="relative min-w-0 flex-1">
                <Input
                  aria-label={`${label}: value for ${r.key || `row ${i + 1}`}`}
                  type={r.value && shown.has(r.id) ? 'text' : 'password'}
                  autoComplete="new-password"
                  autoCapitalize="off"
                  autoCorrect="off"
                  spellCheck={false}
                  value={r.value}
                  onChange={(e) => update(r.id, { value: e.target.value })}
                  placeholder={r.saved ? 'Saved' : 'Value'}
                  className={cn('h-10 font-mono sm:text-[13.5px]', r.value && 'pr-10')}
                />
                {r.value ? (
                  <Tooltip label={shown.has(r.id) ? 'Hide' : 'Show'}>
                    <button
                      type="button"
                      onClick={() => toggleShown(r.id)}
                      aria-label={shown.has(r.id) ? `Hide the value of ${r.key || `row ${i + 1}`}` : `Show the value of ${r.key || `row ${i + 1}`}`}
                      aria-pressed={shown.has(r.id)}
                      className="absolute inset-y-0 right-0 flex w-10 items-center justify-center rounded-r-xl text-subtle-foreground outline-none hover:text-foreground focus-visible:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring"
                    >
                      {shown.has(r.id) ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
                    </button>
                  </Tooltip>
                ) : null}
              </div>
              <Button variant="quiet" size="icon-sm" aria-label={`Remove ${r.key || `row ${i + 1}`}`} onClick={() => onChange(rows.filter((x) => x.id !== r.id))}>
                <X />
              </Button>
            </li>
          ))}
        </ul>
      ) : null}
      <Button variant="ghost" size="xs" className={cn('-ml-2.5', rows.length > 0 && 'mt-1.5')} onClick={() => onChange([...rows, newRow()])}>
        <Plus /> {addLabel}
      </Button>
    </fieldset>
  )
}

export function TestResultView({ result, className }: { result: ConnectorTestResult; className?: string }) {
  // the result lands below the fold of a long form: bring it into view
  const ref = useRef<HTMLDivElement>(null)
  // in braces: newer browsers return a promise from it, which React would take for a cleanup function
  useEffect(() => {
    ref.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
  }, [result])
  if (!result.ok) {
    return (
      <div ref={ref} role="status" className={cn('flex items-start gap-2.5 rounded-xl bg-destructive-soft px-3.5 py-3 text-[13.5px] leading-snug text-destructive', className)}>
        <XCircle className="mt-0.5 size-4 shrink-0" />
        <div className="min-w-0">
          <p className="font-medium">Couldn’t connect</p>
          <p className="mt-0.5 break-words text-destructive/90">{result.error ?? 'It stopped before answering.'}</p>
        </div>
      </div>
    )
  }
  const shown = result.tools.slice(0, 14)
  return (
    <div ref={ref} role="status" className={cn('rounded-xl bg-success-soft px-3.5 py-3 text-[13.5px] leading-snug', className)}>
      <p className="flex items-center gap-2 font-medium text-success">
        <CheckCircle2 className="size-4 shrink-0" />
        {result.tools.length === 0 ? 'Connected, but it has no tools.' : `Connected. Found ${result.tools.length} ${result.tools.length === 1 ? 'tool' : 'tools'}.`}
      </p>
      {shown.length > 0 ? (
        <ul className="mt-2 flex flex-wrap gap-1.5">
          {shown.map((t) => (
            <li key={t.name} title={t.description} className="max-w-full truncate rounded-full bg-card/80 px-2.5 py-0.5 font-mono text-[12px] text-foreground/80">
              {t.name}
            </li>
          ))}
          {result.tools.length > shown.length ? <li className="px-1 py-0.5 text-[12px] text-muted-foreground">+{result.tools.length - shown.length} more</li> : null}
        </ul>
      ) : null}
    </div>
  )
}

/** Runs a connection test and remembers which draft it was for, so a stale result disappears on edit. */
export function useConnectionTest() {
  const [state, setState] = useState<{ sig: string; result: ConnectorTestResult } | null>(null)
  const [testing, setTesting] = useState(false)
  const run = async (input: ConnectorTestInput, sig: string) => {
    setTesting(true)
    try {
      setState({ sig, result: await api.testConnector(input) })
    } catch (e) {
      setState({ sig, result: { ok: false, tools: [], error: humanError(e), signIn: false } })
    } finally {
      setTesting(false)
    }
  }
  return { testing, run, resultFor: (sig: string) => (state && state.sig === sig ? state.result : null), clear: () => setState(null) }
}
