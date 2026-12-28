// /settings and /settings/<section>: the list, and one thing of it. With room for both, the list stays at the left.
import { Navigate, useParams, useRouterState } from '@tanstack/react-router'
import { HardDrive, Laptop, Moon, Sun, SunMoon } from 'lucide-react'
import type { ReactNode } from 'react'
import { formatRelative } from '@client/format'
import { useBackups, useService } from '@client/queries'
import { RowIcon } from '@screens/row-icon'
import { SettingsList } from '@screens/settings/list'
import { Matrix } from '@screens/settings/matrix'
import { Phones } from '@screens/settings/phones'
import { Providers } from '@screens/settings/providers'
import { Calls } from '@screens/settings/calls'
import { VoiceNotes } from '@screens/settings/voice'
import { WebAccess } from '@screens/settings/web-access'
import { You } from '@screens/settings/you'
import { Backups } from '@web/components/settings/backups'
import { useMatrixDialog, useProviderDialog } from '@web/components/settings/connect'
import { Column } from '@web/components/settings/frame'
import { Machine } from '@web/components/settings/machine'
import { PageHeader } from '@web/components/shell/app-shell'
import { Row } from '@web/components/ui/index'
import { QrCode } from '@web/components/ui/qr'
import { Segmented } from '@web/components/ui/segmented'
import { useMedia } from '@web/lib/media'
import { useSettingsSections, type SettingsId } from '@client/places'
import { setThemePref, useThemePref, type ThemePref } from '@web/lib/theme'

const BODIES: Record<SettingsId, () => ReactNode> = {
  you: () => <You />,
  brains: () => <ProvidersPage />,
  voice: () => <VoiceNotes />,
  calls: () => <Calls />,
  matrix: () => <MatrixPage />,
  phones: () => <Phones qr={(text) => <QrCode text={text} />} />,
  web: () => <WebAccess />,
  machine: () => <Machine />,
  backups: () => <Backups />,
  appearance: () => <Appearance />,
}

export function SettingsPage() {
  const { section = '' } = useParams({ strict: false })
  // links in old messages and older Mac apps: /settings#brains
  const hash = useRouterState({ select: (s) => s.location.hash })
  const hasRoom = useMedia('(width >= 64rem)')
  const sections = useSettingsSections()
  const at = sections.find((s) => s.id === section)

  if (!section && sections.some((s) => s.id === hash)) return <Navigate to="/settings/$section" params={{ section: hash }} replace />
  if (section && !at) return <Navigate to="/settings" replace />
  if (!section && hasRoom) return <Navigate to="/settings/$section" params={{ section: 'you' }} replace />

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <PageHeader back={at && !hasRoom ? '/settings' : undefined}>
        <h1 className="truncate text-[15px] font-semibold tracking-tight">{hasRoom ? 'Settings' : (at?.name ?? 'Settings')}</h1>
      </PageHeader>
      <div className="flex min-h-0 flex-1">
        {hasRoom ? (
          <nav data-side aria-label="Settings" className="w-80 shrink-0 overflow-y-auto px-4 pt-3.5 pb-8 scrollbar-thin">
            <List />
          </nav>
        ) : null}
        <Column of={section}>
          {at && hasRoom ? <h2 className="pt-1 pb-1 text-[20px] font-semibold tracking-tight">{at.name}</h2> : null}
          {at ? (
            BODIES[at.id]()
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

function List() {
  const theme = useThemePref()
  const version = useService().data?.version
  const b = useBackups().data
  const machine = useSettingsSections().find((s) => s.id === 'machine')!.name
  return (
    <SettingsList>
      <Row href="/settings/machine" icon={<RowIcon of={Laptop} />} title={machine}>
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
  const [dialog, open] = useProviderDialog({ software: true })
  return (
    <>
      <Providers updates onOpen={(b, again) => open(b, { again })} />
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
