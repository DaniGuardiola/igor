// A plugin of the owner's own, an MCP server: added from whatever its docs say, and how it runs.
import { useQueryClient } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { useEffect, useRef, useState, type SubmitEvent } from 'react'
import { toast } from 'sonner'
import { fillIn, readSetup } from '@client/connector-paste'
import { api, humanError } from '@client/api'
import { isBroken } from '@client/plugins'
import { keys, removingConnectors, storeConnector } from '@client/queries'
import { ConnectApp, Finish, stopConnecting } from '@screens/connect/app'
import { Emblem, IconTile, Problem } from '@screens/connect/parts'
import type { ConnectorDetail, ConnectorInfo, CustomTransport } from '@shared/types'
import { draftFromTransport, draftSignature, TestResultView, tidyDraft, TransportEditor, transportFromDraft, useConnectionTest } from './connector-editor'
import { Button } from './ui/button'
import { Confirm, Dialog } from './ui/dialog'
import { Expand, Fading, Field } from './ui'
import { Input, SecretInput, Textarea } from './ui/input'

const PLAIN = { autoComplete: 'off', autoCapitalize: 'none', autoCorrect: 'off', spellCheck: false } as const

/** `onDone`: it's added, and who may use it is settled */
export function AddOwnDialog({ onClose, onDone }: { onClose: () => void; onDone: (id: string) => void }) {
  const qc = useQueryClient()
  const [text, setText] = useState('')
  const [named, setNamed] = useState<string | null>(null)
  const [values, setValues] = useState<Record<string, string>>({})
  const [busy, setBusy] = useState(false)
  /** what the server said, about this very text */
  const [error, setError] = useState<string | null>(null)
  const [isSettled, setSettled] = useState(false)
  const [made, setMade] = useState<ConnectorDetail | null>(null)
  // closed while it was being tried: then it isn't added
  const gone = useRef(false)
  const missing = useRef<HTMLDivElement>(null)
  useEffect(() => {
    gone.current = false
    return () => void (gone.current = true)
  }, [])

  const read = readSetup(text)
  const setup = read && 'transport' in read ? read : null
  const name = named ?? setup?.name ?? ''
  const isComplete = !!setup && !!name.trim() && setup.missing.every((m) => values[m.mark]?.trim())
  const problem = error ?? (isSettled && read && 'error' in read ? read.error : null)

  const type = (mark: string, value: string) => setValues({ ...values, [mark]: value })

  const add = async (e: SubmitEvent) => {
    e.preventDefault()
    setSettled(true)
    if (!isComplete || busy) return
    setBusy(true)
    setError(null)
    try {
      const transport = fillIn(setup, values)
      const tried = await api.testConnector({ name: name.trim(), transport })
      if (gone.current) return
      if (!tried.ok && !tried.signIn) return setError(tried.error)
      const c = await api.createConnector({ name: name.trim(), transport })
      if (gone.current) return void (await api.deleteConnector(c.id))
      storeConnector(qc, c)
      setMade(c)
    } catch (err) {
      setError(humanError(err))
    } finally {
      setBusy(false)
    }
  }
  const close = () => {
    if (made) stopConnecting(made.id)
    onClose()
  }

  return (
    <Dialog
      open
      onOpenChange={(o) => !o && close()}
      title="Your own"
      hideTitle={!!made}
      filled={!made && !!text.trim()}
      steady={busy || !!made}
      footer={
        made ? undefined : (
          <Button type="submit" form="own" loading={busy} disabled={!isComplete}>
            Add
          </Button>
        )
      }
    >
      <Fading id={made ? 'made' : 'form'}>
        {made ? (
          <div className="pt-8 pb-4">
            {isBroken(made) ? (
              <ConnectApp app={made} onDone={() => onDone(made.id)} />
            ) : (
              <>
                <Emblem connected>
                  <IconTile name={null} />
                </Emblem>
                <Finish c={made} onDone={() => onDone(made.id)} />
              </>
            )}
          </div>
        ) : (
          <form id="own" onSubmit={(e) => void add(e)} className="space-y-4 pt-1 pb-2">
            <Textarea
              aria-label="How it runs"
              placeholder="Paste a command, a link, or the setup from its docs"
              value={text}
              disabled={busy}
              onChange={(e) => {
                setText(e.target.value)
                setError(null)
                setSettled(false)
              }}
              // what was typed was for another one, and the cursor goes on to what's missing
              onPaste={() => {
                setValues({})
                setTimeout(() => {
                  setSettled(true)
                  missing.current?.querySelector('input')?.focus()
                })
              }}
              onBlur={() => setSettled(true)}
              {...PLAIN}
              className="field-sizing-content max-h-60 font-mono text-[14px] break-all placeholder:font-sans sm:text-[13px]"
            />
            <Expand open={!!setup}>
              <div className="space-y-4 p-0.5">
                <Field label="Name">
                  <Input value={name} onChange={(e) => setNamed(e.target.value)} maxLength={40} disabled={busy} autoComplete="off" />
                </Field>
                <div ref={missing} className="space-y-4 empty:hidden">
                  {setup?.missing.map((m) => (
                    <Field key={m.mark + m.label} label={m.label}>
                      {m.isSecret ? (
                        <SecretInput value={values[m.mark] ?? ''} onChange={(e) => type(m.mark, e.target.value)} disabled={busy} {...PLAIN} autoComplete="new-password" label={m.label} />
                      ) : (
                        <Input value={values[m.mark] ?? ''} onChange={(e) => type(m.mark, e.target.value)} disabled={busy} {...PLAIN} />
                      )}
                    </Field>
                  ))}
                </div>
              </div>
            </Expand>
            {problem ? <Problem>{problem}</Problem> : null}
          </form>
        )}
      </Fading>
    </Dialog>
  )
}

export function EditOwnDialog({ c, transport: was, onClose }: { c: ConnectorDetail; transport: CustomTransport; onClose: () => void }) {
  const qc = useQueryClient()
  const [first] = useState(() => draftFromTransport(was))
  const [name, setName] = useState(c.name)
  const [description, setDescription] = useState(c.description)
  const [draft, setDraft] = useState(first)
  const [saving, setSaving] = useState(false)
  const [removing, setRemoving] = useState(false)
  const test = useConnectionTest()

  const { transport, error } = transportFromDraft(draft)
  // a setup block we can't use is already explained in its field
  const shownError = error && !tidyDraft(draft).error ? error : null
  const sig = draftSignature(draft)
  const moved = sig !== draftSignature(first)
  const changed = moved || name.trim() !== c.name || description.trim() !== c.description
  const result = test.resultFor(sig)

  const save = async () => {
    if (!transport || !name.trim()) return
    setSaving(true)
    try {
      const now = await api.updateConnector(c.id, { name: name.trim(), description: description.trim(), ...(moved ? { transport } : {}) })
      storeConnector(qc, now)
      onClose()
    } catch (e) {
      toast.error(humanError(e))
      setSaving(false)
    }
  }

  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={c.name}
      filled={changed}
      className="sm:w-[min(580px,calc(100vw-2rem))]"
      footer={
        <>
          <Button variant="destructive-ghost" className="mr-auto -ml-2" disabled={saving} onClick={() => setRemoving(true)}>
            Remove
          </Button>
          <Button variant="outline" loading={test.testing} disabled={!transport || saving} onClick={() => transport && void test.run({ id: c.id, transport }, sig)}>
            Test
          </Button>
          <Button loading={saving} disabled={!changed || !transport || !name.trim() || test.testing} onClick={() => void save()}>
            Save
          </Button>
        </>
      }
    >
      <div className="space-y-4 pt-1 pb-2">
        <Field label="Name">
          <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={40} />
        </Field>
        <Field label="What it’s for">
          <Input value={description} onChange={(e) => setDescription(e.target.value)} maxLength={200} />
        </Field>
        <TransportEditor value={draft} onChange={setDraft} />
        {shownError && moved ? <p className="text-[13px] text-destructive">{shownError}</p> : null}
        {result ? <TestResultView result={result} /> : null}
      </div>
      <Remove c={c} open={removing} onClose={() => setRemoving(false)} />
    </Dialog>
  )
}

function Remove({ c, open, onClose }: { c: ConnectorDetail; open: boolean; onClose: () => void }) {
  const qc = useQueryClient()
  const navigate = useNavigate()
  const [busy, setBusy] = useState(false)
  const remove = async () => {
    setBusy(true)
    removingConnectors.add(c.id)
    try {
      await api.deleteConnector(c.id)
      qc.setQueryData(keys.connectors, (list: ConnectorInfo[] | undefined) => list?.filter((x) => x.id !== c.id))
      await navigate({ to: '/plugins', replace: true, ignoreBlocker: true })
      qc.removeQueries({ queryKey: keys.connector(c.id) })
      for (const queryKey of [keys.connectors, keys.agents, ['agent'], keys.setup]) void qc.invalidateQueries({ queryKey })
    } catch (e) {
      toast.error(humanError(e))
      setBusy(false)
    } finally {
      removingConnectors.delete(c.id)
    }
  }
  return (
    <Confirm
      open={open}
      onOpenChange={(o) => !o && onClose()}
      title={`Remove ${c.name}?`}
      description="Your assistants can’t use it any more."
      confirmLabel="Remove"
      destructive
      loading={busy}
      onConfirm={() => void remove()}
    />
  )
}
