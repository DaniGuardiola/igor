import { Tooltip } from '@web/components/ui/tooltip'
// Settings → Web access: igor's address on its own machine, and the one it can have on the web, behind a
// Cloudflare sign-in. The server checks the values and whether they work; nothing needs a restart.
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Check, ExternalLink, X } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import { toast } from 'sonner'
import type { RemoteAccess, ServiceStatus, WebAccess } from '@shared/types'
import { Button, buttonVariants } from '@web/components/ui/button'
import { CopyButton } from '@web/components/ui/copy-button'
import { Confirm } from '@web/components/ui/dialog'
import { Hint, Input, Label } from '@web/components/ui/input'
import { Section, Skeleton } from '@web/components/ui/misc'
import { Pill } from '@web/components/ui/pill'
import { api, humanError } from '@web/lib/api'
import { keys, useMachine, useService, useWebAccess } from '@web/lib/queries'
import { useUnsaved } from '@web/lib/unsaved'
import { formatRelative } from '@web/lib/utils'

const GUIDE = 'https://github.com/DaniGuardiola/igor/blob/main/docs/phone.md#a-web-address'

export function WebAccessSection() {
  const service = useService()
  const access = useWebAccess()
  const error = service.error ?? access.error
  return (
    <Section id="web" title="Web access" description="Open igor in a browser: where it runs, and from your phone.">
      {service.data && access.data ? (
        <div className="space-y-4">
          <Addresses service={service.data} access={access.data} />
          <RemoteForm service={service.data} saved={access.data.remote} />
        </div>
      ) : error ? (
        <p className="text-[14px] text-muted-foreground">{humanError(error)}</p>
      ) : (
        <Skeleton className="h-64 rounded-2xl" />
      )}
    </Section>
  )
}

function Addresses({ service, access }: { service: ServiceStatus; access: WebAccess }) {
  const open = useMutation({ mutationFn: api.openBrowser })
  const { machine, address, publicUrl } = service
  return (
    <ul className="divide-y overflow-hidden rounded-2xl border bg-card shadow-soft">
      <Address
        title={`On ${useMachine()}`}
        url={address}
        open={
          // only its own browser can be given the key
          machine.here ? (
            <Button variant="quiet" size="icon-sm" aria-label="Open in browser" loading={open.isPending} onClick={() => open.mutate()}>
              <ExternalLink />
            </Button>
          ) : null
        }
      >
        {machine.here ? 'It only opens here. The button opens it in your browser, and lets that browser in from then on.' : 'It only opens there.'}
      </Address>
      {publicUrl ? (
        <Address
          title="Anywhere"
          url={publicUrl}
          pill={
            access.lastVisitAt ? (
              <Pill tone="success" dot>
                Works
              </Pill>
            ) : (
              <Pill dot>Not used yet</Pill>
            )
          }
          open={
            <Tooltip label="Open the web address">
              <a className={buttonVariants({ variant: 'quiet', size: 'icon-sm' })} href={publicUrl} target="_blank" rel="noreferrer" aria-label="Open the web address">
                <ExternalLink />
              </a>
            </Tooltip>
          }
        >
          {access.lastVisitAt ? `After your Cloudflare sign-in. Last opened ${formatRelative(access.lastVisitAt)}.` : 'After your Cloudflare sign-in. Open it once to see that it works.'}
        </Address>
      ) : null}
    </ul>
  )
}

function Address({ title, url, pill, open, children }: { title: string; url: string; pill?: ReactNode; open: ReactNode; children: ReactNode }) {
  return (
    <li className="flex items-center gap-1 py-3.5 pr-2.5 pl-4">
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2">
          <span className="text-[13px] text-muted-foreground">{title}</span>
          {pill}
        </div>
        <p className="mt-0.5 text-[15px] font-medium break-all select-text">{url}</p>
        <p className="mt-0.5 text-[13px] text-muted-foreground">{children}</p>
      </div>
      <CopyButton text={url} what="address" />
      {open}
    </li>
  )
}

const NONE: RemoteAccess = { publicUrl: '', teamDomain: '', aud: '', viewUrl: '' }

function RemoteForm({ service, saved }: { service: ServiceStatus; saved: RemoteAccess }) {
  const qc = useQueryClient()
  const [values, setValues] = useState(saved)
  const [turningOff, setTurningOff] = useState(false)
  const isOn = saved.publicUrl !== ''
  const [open, setOpen] = useState(isOn)
  const dirty = (Object.keys(NONE) as (keyof RemoteAccess)[]).some((k) => values[k].trim() !== saved[k])
  useUnsaved(dirty)
  // both say what went wrong beside the fields, so there's no toast
  const onError = () => {}
  const check = useMutation({ mutationFn: api.checkWebAccess, onError })
  const save = useMutation({
    mutationFn: api.saveWebAccess,
    onError,
    onSuccess: (access) => {
      qc.setQueryData(keys.webAccess, access)
      void qc.invalidateQueries({ queryKey: keys.service })
      // as igor wrote them down: "my-team" became the team's whole address
      setValues(access.remote)
      setTurningOff(false)
      if (access.remote.publicUrl) check.mutate()
      else setOpen(false)
      toast.success(access.remote.publicUrl ? 'Saved' : 'Web access is off')
    },
  })
  const field = (key: keyof RemoteAccess, label: string, placeholder: string, hint: ReactNode) => (
    <div>
      <Label htmlFor={`web-${key}`}>{label}</Label>
      <Input
        id={`web-${key}`}
        value={values[key]}
        onChange={(e) => {
          setValues({ ...values, [key]: e.target.value })
          save.reset()
        }}
        placeholder={placeholder}
        autoComplete="off"
        autoCapitalize="none"
        autoCorrect="off"
        spellCheck={false}
        aria-describedby={`web-${key}-hint`}
      />
      <Hint id={`web-${key}-hint`}>{hint}</Hint>
    </div>
  )
  if (!open) {
    return (
      <div className="rounded-2xl border border-dashed px-4 py-3.5 text-[13.5px] leading-relaxed text-muted-foreground">
        <p>To use igor from your phone, give it an address on the web. Cloudflare asks for your sign-in before anybody gets to it. You need a domain on Cloudflare, and about fifteen minutes.</p>
        <Button variant="outline" size="sm" className="mt-3" onClick={() => setOpen(true)}>
          Set up
        </Button>
      </div>
    )
  }
  return (
    <form
      className="space-y-4 rounded-2xl border bg-card p-4 shadow-soft sm:p-5"
      onSubmit={(e) => {
        e.preventDefault()
        check.reset()
        save.mutate(values)
      }}
    >
      <p className="text-[13.5px] leading-relaxed text-muted-foreground">
        These come from your Cloudflare account, after you made a tunnel to <code className="text-foreground">{service.address.replace('localhost', '127.0.0.1')}</code> and an Access application.{' '}
        <a className="text-foreground underline underline-offset-2" href={GUIDE} target="_blank" rel="noreferrer">
          The steps
        </a>
      </p>
      {field('publicUrl', 'igor’s address', 'https://igor.example.com', 'What you open on your phone.')}
      {field('teamDomain', 'Access team domain', 'my-team.cloudflareaccess.com', 'In Cloudflare Zero Trust, under Settings.')}
      {field('aud', 'Access audience tag', '64 letters and digits', 'On the Access application: Application Audience (AUD) Tag. With both, igor checks every visitor’s sign-in itself.')}
      {field(
        'viewUrl',
        'Address for the computer’s screen (optional)',
        'https://igor-computer.example.com',
        'A second name in the same tunnel and application. Without it, you see the screen only where igor runs.',
      )}
      {save.error ? (
        <p role="alert" className="text-[13.5px] text-destructive">
          {humanError(save.error)}
        </p>
      ) : null}
      {check.error ? <p className="text-[13.5px] text-destructive">{humanError(check.error)}</p> : null}
      {check.data ? (
        <ul className="space-y-1.5" aria-live="polite">
          {check.data.map((c) => (
            <li key={c.text} className="flex gap-2 text-[13.5px] leading-relaxed">
              {c.ok ? <Check className="mt-[3px] size-4 shrink-0 text-success" aria-label="Fine:" /> : <X className="mt-[3px] size-4 shrink-0 text-destructive" aria-label="Problem:" />}
              {c.text}
            </li>
          ))}
        </ul>
      ) : null}
      <div className="flex flex-wrap items-center justify-end gap-2">
        {isOn ? (
          <>
            <Button type="button" variant="destructive-ghost" className="mr-auto -ml-2" onClick={() => setTurningOff(true)}>
              Turn off
            </Button>
            <Button type="button" variant="outline" loading={check.isPending} disabled={dirty} onClick={() => check.mutate()}>
              Check
            </Button>
          </>
        ) : null}
        <Button type="submit" loading={save.isPending} disabled={!dirty}>
          Save
        </Button>
      </div>
      <Confirm
        open={turningOff}
        onOpenChange={setTurningOff}
        title="Turn off web access?"
        description={service.machine.here ? 'igor then only opens here.' : `igor then only opens on ${service.machine.name}. This page stops working at once.`}
        confirmLabel="Turn off"
        destructive
        loading={save.isPending}
        onConfirm={() => save.mutate(NONE)}
      />
    </form>
  )
}
