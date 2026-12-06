import { useRouterState } from '@tanstack/react-router'
import { Moon, Sun, SunMoon } from 'lucide-react'
import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import type { OwnerProfile } from '@shared/types'
import { TimezoneField } from '@web/components/timezone-field'
import { Button } from '@web/components/ui/button'
import { Hint, Input, Label, Textarea } from '@web/components/ui/input'
import { PageHeader } from '@web/components/shell/app-shell'
import { ChatGptSignIn } from '@web/components/chatgpt-sign-in'
import { ClaudeSignIn } from '@web/components/claude-sign-in'
import { BrainMark, brainState } from '@web/components/status'
import { Section, Skeleton } from '@web/components/ui/misc'
import { Pill } from '@web/components/ui/pill'
import { Segmented } from '@web/components/ui/segmented'
import { MatrixSection } from '@web/components/matrix-accounts'
import { humanError } from '@web/lib/api'
import { useBrains, useProfile, useSaveProfile } from '@web/lib/queries'
import { setThemePref, useThemePref } from '@web/lib/theme'
import { browserTimezone } from '@web/lib/utils'

export function SettingsPage() {
  const brains = useBrains()
  const theme = useThemePref()
  // /settings#brains, /settings#matrix (assistants link here): scroll there once the page has content
  const hash = useRouterState({ select: (s) => s.location.hash })
  const ready = !brains.isLoading
  useEffect(() => {
    if (!hash || !ready) return
    const t = setTimeout(() => document.getElementById(hash)?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 60)
    return () => clearTimeout(t)
  }, [hash, ready])
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <PageHeader>
        <h1 className="text-[15px] font-semibold tracking-tight">Settings</h1>
      </PageHeader>
      <div className="min-h-0 flex-1 overflow-y-auto scrollbar-thin">
        <div className="mx-auto w-full max-w-[640px] divide-y px-4 pb-16 sm:px-6">
          <YouSection />
          <Section id="brains" title="Brains" description="What your assistants think with. Each assistant picks one in its settings.">
            {brains.isLoading ? (
              <Skeleton className="h-36 rounded-2xl" />
            ) : brains.error ? (
              <p className="text-[14px] text-muted-foreground">{humanError(brains.error)}</p>
            ) : (
              <ul className="divide-y overflow-hidden rounded-2xl border bg-card shadow-soft">
                {brains.data?.map((b) => {
                  const st = brainState(b)
                  return (
                    <li key={b.id} className="flex items-start gap-3 px-4 py-3.5">
                      <BrainMark id={b.id} />
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          <span className="text-[15px] font-medium">{b.name}</span>
                          <Pill tone={st.tone} dot>
                            {st.label}
                          </Pill>
                        </div>
                        <p className="mt-0.5 text-[13px] text-muted-foreground">
                          {b.state !== 'ready' && b.detail ? b.detail : `${b.models.length} models · default ${b.models.find((m) => m.id === b.defaultModel)?.name ?? b.defaultModel}`}
                        </p>
                        {b.id === 'chatgpt' ? <ChatGptSignIn brain={b} className="mt-3" /> : <ClaudeSignIn brain={b} className="mt-2" allowSignOut />}
                      </div>
                    </li>
                  )
                })}
              </ul>
            )}
          </Section>
          <MatrixSection />
          <Section title="Appearance">
            <Segmented
              aria-label="Theme"
              value={theme}
              onChange={setThemePref}
              options={[
                { value: 'system', label: 'System', icon: <SunMoon /> },
                { value: 'light', label: 'Light', icon: <Sun /> },
                { value: 'dark', label: 'Dark', icon: <Moon /> },
              ]}
            />
          </Section>
          <Section title="About">
            <p className="text-[14px] leading-relaxed text-muted-foreground">
              igor runs on your Mac: the assistants, their connectors and their computer all live in one quiet process.
              <span className="max-sm:hidden"> Press <kbd className="rounded border bg-muted px-1 text-[12px]">⌘K</kbd> anywhere to jump around.</span>
            </p>
          </Section>
        </div>
      </div>
    </div>
  )
}

function YouSection() {
  const profile = useProfile()
  return (
    <Section title="You" description="What your assistants know about you. They read this before every conversation.">
      {profile.isLoading ? (
        <Skeleton className="h-64 rounded-2xl" />
      ) : profile.error ? (
        <p className="text-[14px] text-muted-foreground">{humanError(profile.error)}</p>
      ) : (
        // remount (fresh fields) only when the saved profile itself changes, e.g. after a save
        <YouForm key={JSON.stringify(profile.data ?? null)} profile={profile.data ?? null} />
      )}
    </Section>
  )
}

function YouForm({ profile }: { profile: OwnerProfile | null }) {
  const save = useSaveProfile()
  const [name, setName] = useState(profile?.name ?? '')
  const [about, setAbout] = useState(profile?.about ?? '')
  const [timezone, setTimezone] = useState(profile?.timezone || browserTimezone())
  const dirty =
    !profile || name.trim() !== profile.name || about.trim() !== profile.about.trim() || timezone !== profile.timezone
  return (
    <form
      className="space-y-4 rounded-2xl border bg-card p-4 shadow-soft sm:p-5"
      onSubmit={(e) => {
        e.preventDefault()
        if (!name.trim()) return
        // "about" is shared/USER.md, which the assistants also write: send it only when edited here, so a
        // save never overwrites it with a stale or empty copy
        const aboutChanged = about.trim() !== (profile?.about ?? '').trim()
        save.mutate(
          { name: name.trim(), timezone, ...(aboutChanged ? { about: about.trim() } : {}) },
          { onSuccess: () => toast.success('Saved') },
        )
      }}
    >
      <div>
        <Label htmlFor="you-name">Name</Label>
        <Input id="you-name" value={name} onChange={(e) => setName(e.target.value)} autoComplete="given-name" maxLength={60} />
      </div>
      <div>
        <Label htmlFor="you-tz">Timezone</Label>
        <TimezoneField id="you-tz" value={timezone} onChange={setTimezone} />
      </div>
      <div>
        <Label htmlFor="you-about">About you</Label>
        <Textarea
          id="you-about"
          value={about}
          onChange={(e) => setAbout(e.target.value)}
          placeholder="Where you live, what you do, how you like to be spoken to…"
          maxLength={16000}
          className="min-h-32"
        />
        <Hint>Your assistants may add to this as they learn about you.</Hint>
      </div>
      <div className="flex items-center justify-end gap-3">
        <Button type="submit" loading={save.isPending} disabled={!name.trim() || !dirty}>
          Save
        </Button>
      </div>
    </form>
  )
}
