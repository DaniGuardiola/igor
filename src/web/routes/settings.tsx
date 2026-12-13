// /settings and /settings/<section>: the list, and one thing of it. With room for both, the list stays at the left.
import { Navigate, useParams, useRouterState } from '@tanstack/react-router'
import { HardDrive, Laptop, Moon, Sun, SunMoon } from 'lucide-react'
import type { ReactNode } from 'react'
import { formatRelative } from '@client/format'
import { useBackups, useMachine, useService } from '@client/queries'
import { RowIcon } from '@screens/row-icon'
import { SettingsList } from '@screens/settings/list'
import { Matrix } from '@screens/settings/matrix'
import { Phones } from '@screens/settings/phones'
import { Providers } from '@screens/settings/providers'
import { VoiceNotes } from '@screens/settings/voice'
import { WebAccess } from '@screens/settings/web-access'
import { You } from '@screens/settings/you'
import { Backups } from '@web/components/settings/backups'
import { useMatrixDialog, useProviderDialog } from '@web/components/settings/connect'
import { BackButton, Column } from '@web/components/settings/frame'
import { Machine } from '@web/components/settings/machine'
import { PageHeader } from '@web/components/shell/app-shell'
import { Row } from '@web/components/ui/index'
import { QrCode } from '@web/components/ui/qr'
import { Segmented } from '@web/components/ui/segmented'
import { useMedia } from '@web/lib/media'
import { setThemePref, useThemePref, type ThemePref } from '@web/lib/theme'
import { useTitle } from '@web/lib/title'

const SECTIONS: Record<string, { title: string; body: () => ReactNode }> = {
  you: { title: 'You', body: () => <You /> },
  brains: { title: 'Providers', body: () => <ProvidersPage /> },
  voice: { title: 'Voice notes', body: () => <VoiceNotes /> },
  matrix: { title: 'Matrix', body: () => <MatrixPage /> },
  phones: { title: 'Phones', body: () => <Phones qr={(text) => <QrCode text={text} />} /> },
  web: { title: 'Web access', body: () => <WebAccess /> },
  machine: { title: 'This Mac', body: () => <Machine /> },
  backups: { title: 'Backups', body: () => <Backups /> },
  appearance: { title: 'Appearance', body: () => <Appearance /> },
}

export function SettingsPage() {
  const { section = '' } = useParams({ strict: false })
  // links in old messages and older Mac apps: /settings#brains
  const hash = useRouterState({ select: (s) => s.location.hash })
  const hasRoom = useMedia('(width >= 64rem)')
  const machine = useMachineName()
  const at = SECTIONS[section]
  const title = section === 'machine' ? machine : at?.title
  useTitle(title ?? 'Settings')

  if (!section && hash in SECTIONS) return <Navigate to="/settings/$section" params={{ section: hash }} replace />
  if (section && !at) return <Navigate to="/settings" replace />
  if (!section && hasRoom) return <Navigate to="/settings/$section" params={{ section: 'you' }} replace />

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <PageHeader>
        {at && !hasRoom ? <BackButton to="/settings" /> : null}
        <h1 className="truncate text-[15px] font-semibold tracking-tight">{hasRoom ? 'Settings' : (title ?? 'Settings')}</h1>
      </PageHeader>
      <div className="flex min-h-0 flex-1">
        {hasRoom ? (
          <nav data-side aria-label="Settings" className="w-[320px] shrink-0 overflow-y-auto px-4 pb-8 scrollbar-thin">
            <List />
          </nav>
        ) : null}
        <Column of={section}>
          {at && hasRoom ? <h2 className="pt-1 pb-1 text-[20px] font-semibold tracking-tight">{title}</h2> : null}
          {at ? (
            at.body()
          ) : (
            <div className="pt-2">
              <List />
            </div>
          )}
        </Column>
      </div>
    </div>
  )
}

const THEMES: { value: ThemePref; label: string; icon: typeof Sun }[] = [
  { value: 'system', label: 'System', icon: SunMoon },
  { value: 'light', label: 'Light', icon: Sun },
  { value: 'dark', label: 'Dark', icon: Moon },
]

/** "This Mac", or its name from somewhere else */
function useMachineName() {
  const name = useMachine()
  return name[0]!.toUpperCase() + name.slice(1)
}

function List() {
  const theme = useThemePref()
  const version = useService().data?.version
  const b = useBackups().data
  return (
    <SettingsList>
      <Row href="/settings/machine" icon={<RowIcon of={Laptop} />} title={useMachineName()}>
        {version}
      </Row>
      <Row href="/settings/backups" icon={<RowIcon of={HardDrive} />} title="Backups">
        {!b ? null : !b.folder ? 'Off' : b.running ? 'Backing up…' : b.error ? <span className="text-[13.5px] text-destructive">Didn’t work</span> : b.last ? formatRelative(b.last.at) : 'On'}
      </Row>
      <Row href="/settings/appearance" icon={<RowIcon of={SunMoon} />} title="Appearance">
        {THEMES.find((t) => t.value === theme)!.label}
      </Row>
    </SettingsList>
  )
}

function ProvidersPage() {
  const [dialog, open] = useProviderDialog()
  return (
    <>
      <Providers onOpen={(b, again) => open(b, { again })} />
      {dialog}
    </>
  )
}

function MatrixPage() {
  const [dialog, open] = useMatrixDialog()
  return (
    <>
      <Matrix onConnect={open} />
      {dialog}
    </>
  )
}

function Appearance() {
  return (
    <div className="pt-4">
      <Segmented label="Theme" value={useThemePref()} onChange={setThemePref} options={THEMES} />
    </div>
  )
}
