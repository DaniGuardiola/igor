// What a connector needs before it works: its download, its app's OK, its settings. On its page and in the first run.
import { useQueryClient } from '@tanstack/react-query'
import { AlertTriangle, Download, Info, Plug } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { toast } from 'sonner'
import type { ConnectorDetail, ConnectorSettingField } from '@shared/types'
import { Button } from '@web/components/ui/button'
import { CopyButton } from '@web/components/ui/copy-button'
import { Hint, Input, Label, Textarea } from '@web/components/ui/input'
import { Spinner } from '@web/components/ui/spinner'
import { api, humanError } from '@web/lib/api'
import { storeConnector, useConnectorConnect, useConnectorInstall, useMachine } from '@web/lib/queries'
import { useUnsaved } from '@web/lib/unsaved'
import { cn } from '@web/lib/utils'

/** Connectors whose open-source helper is downloaded on setup: the Set up button, then its progress. */
export function InstallNotice({ c, className }: { c: ConnectorDetail; className?: string }) {
  const setUp = useConnectorInstall()
  const i = c.install
  if (!c.installable || !i || i.state === 'installed') return null
  const busy = i.state === 'installing' || setUp.isPending
  const failed = i.state === 'failed' && !busy
  const start = () => setUp.mutate(c.id, { onError: (e) => toast.error(humanError(e)) })
  const tone = failed ? 'bg-destructive-soft text-destructive' : busy ? 'bg-brand-soft text-brand' : 'bg-warning-soft text-warning-foreground'
  return (
    <div role="status" aria-live="polite" className={cn('rounded-xl px-3.5 py-3 text-[13.5px] leading-snug', tone, className)}>
      <div className="flex items-start gap-2.5">
        {busy ? <Spinner className="mt-0.5 size-4 shrink-0" /> : failed ? <AlertTriangle className="mt-0.5 size-4 shrink-0" /> : <Download className="mt-0.5 size-4 shrink-0" />}
        <div className="min-w-0 flex-1 space-y-1">
          <p className="font-medium break-words">{busy ? `Setting up ${c.name}…` : failed ? "Setting up didn't finish" : `${c.name} needs a one-time download`}</p>
          {busy ? (
            <p className="opacity-90">{i.step ?? 'Starting'}. This can take a few minutes, and you can leave this page meanwhile.</p>
          ) : failed && i.error ? (
            <p className="break-words opacity-90">{i.error}</p>
          ) : null}
          {!busy && c.setupHint ? <SetupHint text={c.setupHint} /> : null}
        </div>
      </div>
      {busy ? null : (
        <div className="mt-3 pl-6.5">
          <Button size="sm" onClick={start}>
            <Download /> {failed ? 'Try again' : 'Set up'}
          </Button>
        </div>
      )}
    </div>
  )
}

/** An app that asks its person whether igor may come in: the Connect button, then the wait for the answer. */
export function ConnectNotice({ c, className }: { c: ConnectorDetail; className?: string }) {
  const machine = useMachine()
  const connect = useConnectorConnect()
  if (!c.connect || c.state === 'disabled') return null
  const waiting = c.connect.state === 'waiting'
  const failed = !waiting && !!c.connect.error
  const go = (cancel = false) => connect.mutate({ id: c.id, cancel }, { onError: (e) => toast.error(humanError(e)) })
  const tone = failed ? 'bg-destructive-soft text-destructive' : 'bg-brand-soft text-brand'
  return (
    <div role="status" aria-live="polite" className={cn('rounded-xl px-3.5 py-3 text-[13.5px] leading-snug', tone, className)}>
      <div className="flex items-start gap-2.5">
        {waiting ? <Spinner className="mt-0.5 size-4 shrink-0" /> : failed ? <AlertTriangle className="mt-0.5 size-4 shrink-0" /> : <Plug className="mt-0.5 size-4 shrink-0" />}
        <div className="min-w-0 flex-1 space-y-1">
          <p className="font-medium break-words">{waiting ? `Waiting for your OK in ${c.name}…` : failed ? c.connect.error : c.stateDetail}</p>
          {waiting ? (
            <p className="opacity-90">
              {c.name} asks you on {machine} if igor may connect.
            </p>
          ) : failed ? null : (
            <p className="opacity-90">
              Press Connect, then allow igor in {c.name} on {machine}.
            </p>
          )}
        </div>
      </div>
      <div className="mt-3 pl-6.5">
        {waiting ? (
          <Button size="sm" variant="outline" onClick={() => go(true)} disabled={connect.isPending}>
            Cancel
          </Button>
        ) : (
          <Button size="sm" onClick={() => go()} loading={connect.isPending}>
            {connect.isPending ? null : <Plug />} Connect
          </Button>
        )}
      </div>
    </div>
  )
}

/** What to do, with its addresses to click and its `commands` to copy */
function SetupHint({ text }: { text: string }) {
  return (
    <p className="break-words whitespace-pre-line opacity-90">
      {text.split(/(`[^`]+`|https?:\/\/[^\s`]*[^\s`.,;:)])/).map((part, i) =>
        part.startsWith('`') ? (
          <span key={i} className="inline-flex max-w-full items-center rounded-md bg-background/60 pl-1.5 align-middle">
            <code className="min-w-0 text-[12.5px] break-words">{part.slice(1, -1)}</code>
            <CopyButton text={part.slice(1, -1)} what="command" />
          </span>
        ) : /^https?:/.test(part) ? (
          <a key={i} href={part} target="_blank" rel="noopener" className="underline underline-offset-2">
            {part.replace(/^https?:\/\//, '')}
          </a>
        ) : (
          part
        ),
      )}
    </p>
  )
}

export function StatusNotice({ c, className }: { c: ConnectorDetail; className?: string }) {
  if (c.state === 'ready' || c.state === 'disabled') return null
  // the setup notice above says what's needed until the download is done
  if (c.installable && c.install && c.install.state !== 'installed') return null
  // the notice above has the way in
  if (c.connect) return null
  if (!c.stateDetail && !c.setupHint) return null
  const tone = c.state === 'error' ? 'bg-destructive-soft text-destructive' : c.state === 'starting' ? 'bg-brand-soft text-brand' : 'bg-warning-soft text-warning-foreground'
  return (
    <div role="status" className={cn('flex items-start gap-2.5 rounded-xl px-3.5 py-3 text-[13.5px] leading-snug', tone, className)}>
      {c.state === 'starting' ? <Info className="mt-0.5 size-4 shrink-0" /> : <AlertTriangle className="mt-0.5 size-4 shrink-0" />}
      <div className="min-w-0 space-y-1">
        {c.stateDetail ? <p className="font-medium break-words">{c.stateDetail}</p> : null}
        {c.setupHint ? <SetupHint text={c.setupHint} /> : null}
      </div>
    </div>
  )
}

// ── Settings (built-ins) ──────────────────────────────────────────────────────────────────────

interface SettingsDraft {
  values: Record<string, string>
  cleared: Set<string>
}

const settingsDraft = (fields: ConnectorSettingField[]): SettingsDraft => ({
  values: Object.fromEntries(fields.map((f) => [f.key, f.kind === 'secret' ? '' : (f.value ?? '')])),
  cleared: new Set(),
})

/** A built-in connector's settings, saved together. */
export function ConnectorSettings({ c, className, onDirty }: { c: ConnectorDetail; className?: string; onDirty?: (dirty: boolean) => void }) {
  const qc = useQueryClient()
  const fieldsSig = JSON.stringify(c.settings)
  const initial = useMemo(() => settingsDraft(c.settings), [fieldsSig]) // eslint-disable-line react-hooks/exhaustive-deps
  const [draft, setDraft] = useState(initial)
  const [saving, setSaving] = useState(false)
  useEffect(() => setDraft(initial), [initial])

  const changes = useMemo(() => {
    const out: Record<string, string | null> = {}
    for (const f of c.settings) {
      const v = draft.values[f.key] ?? ''
      if (f.kind === 'secret') {
        if (v !== '') out[f.key] = v
        else if (draft.cleared.has(f.key)) out[f.key] = ''
      } else if (v !== (f.value ?? '')) out[f.key] = v
    }
    return out
  }, [draft, c.settings])
  const dirty = Object.keys(changes).length > 0
  useUnsaved(dirty)
  useEffect(() => onDirty?.(dirty), [dirty, onDirty])

  const setValue = (key: string, v: string) => setDraft((d) => ({ ...d, values: { ...d.values, [key]: v } }))
  const setCleared = (key: string, on: boolean) =>
    setDraft((d) => {
      const cleared = new Set(d.cleared)
      if (on) cleared.add(key)
      else cleared.delete(key)
      return { values: { ...d.values, [key]: '' }, cleared }
    })

  const save = async () => {
    setSaving(true)
    try {
      const updated = await api.saveConnectorSettings(c.id, changes)
      storeConnector(qc, updated)
      setDraft(settingsDraft(updated.settings))
      if (updated.state === 'ready') toast.success(`Saved. ${updated.name} is working.`)
      else if (updated.state === 'disabled') toast.success('Saved.')
      else toast(`Saved, but ${updated.name} isn't ready yet.`, { description: updated.stateDetail ?? undefined })
    } catch (e) {
      toast.error(humanError(e))
    } finally {
      setSaving(false)
    }
  }

  return (
    <form
      className={cn('space-y-4', className)}
      onSubmit={(e) => {
        e.preventDefault()
        if (dirty) void save()
      }}
    >
      {c.settings.map((f) => (
        <SettingField key={f.key} field={f} value={draft.values[f.key] ?? ''} cleared={draft.cleared.has(f.key)} onChange={(v) => setValue(f.key, v)} onClear={(on) => setCleared(f.key, on)} />
      ))}
      <div className="flex items-center justify-end gap-2 pt-1">
        {dirty ? (
          <Button variant="ghost" size="sm" onClick={() => setDraft(initial)} disabled={saving}>
            Discard
          </Button>
        ) : null}
        <Button type="submit" size="sm" loading={saving} disabled={!dirty}>
          Save
        </Button>
      </div>
    </form>
  )
}

function SettingField({
  field: f,
  value,
  cleared,
  onChange,
  onClear,
}: {
  field: ConnectorSettingField
  value: string
  cleared: boolean
  onChange: (v: string) => void
  onClear: (on: boolean) => void
}) {
  const id = `setting-${f.key}`
  const hintId = f.help ? `${id}-hint` : undefined
  const common = { id, value, 'aria-describedby': hintId, onChange: (e: { target: { value: string } }) => onChange(e.target.value) }
  return (
    <div>
      <div className="flex items-baseline gap-2">
        <Label htmlFor={id} className="min-w-0 flex-1">
          {f.label}
          {!f.required ? <span className="ml-1.5 font-normal text-subtle-foreground">optional</span> : null}
        </Label>
        {f.kind === 'secret' && f.isSet ? (
          <button
            type="button"
            onClick={() => onClear(!cleared)}
            className="mb-1.5 rounded-md text-[12.5px] font-medium text-muted-foreground outline-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring"
          >
            {cleared ? 'Undo' : 'Clear'}
          </button>
        ) : null}
      </div>
      {f.kind === 'multiline' ? (
        <Textarea {...common} placeholder={f.placeholder} spellCheck={false} className="min-h-28 font-mono text-[13px] leading-snug sm:text-[13px]" />
      ) : f.kind === 'secret' ? (
        <Input
          {...common}
          type="password"
          autoComplete="new-password"
          disabled={cleared}
          placeholder={cleared ? 'Will be removed when you save' : f.isSet ? 'Saved — leave empty to keep' : (f.placeholder ?? '')}
        />
      ) : (
        <Input
          {...common}
          inputMode={f.kind === 'number' ? 'numeric' : undefined}
          pattern={f.kind === 'number' ? '[0-9]*' : undefined}
          placeholder={f.placeholder}
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
        />
      )}
      {f.help ? <Hint id={hintId}>{f.help}</Hint> : null}
    </div>
  )
}
