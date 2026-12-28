// Settings: what there is, and how each is now. One thing a screen; the ids are in older links, too.
import type { ReactNode } from 'react'
import { isConnected } from '@client/brains'
import { useBrains, useMatrixAccounts, usePhones, useProfile, useService, useShowsWork, useVoice, useVoiceNotes } from '@client/queries'
import { BrainLogo, Row, SwitchRow, Text, View } from '@ui'
import { AudioLines, Globe, MessageSquare, Mic, Smartphone, Sparkles, User, Wrench } from '@ui/icons'
import { LIST } from '../look'
import { RowIcon } from '../row-icon'

const VALUE = 'shrink-0 text-[13.5px] text-muted-foreground'

/** `children`: the rows that only this app has */
export function SettingsList({ children }: { children?: ReactNode }) {
  const profile = useProfile().data
  const brains = useBrains().data?.filter(isConnected) ?? []
  const voice = useVoiceNotes().data
  const calls = useVoice().data
  const matrix = useMatrixAccounts().data?.length
  const phones = usePhones().data
  const service = useService().data
  const { showsWork, setShowsWork } = useShowsWork()
  return (
    <View className={LIST}>
      <Row href="/settings/you" icon={<RowIcon of={User} />} title="You">
        {profile?.name}
      </Row>
      <Row href="/settings/brains" icon={<RowIcon of={Sparkles} />} title="Providers">
        {brains.length ? (
          <View className="flex-row items-center gap-2">
            {brains.map((b) => (
              <BrainLogo key={b.id} id={b.id} className="size-4 shrink-0" />
            ))}
          </View>
        ) : (
          <Text className={VALUE}>None</Text>
        )}
      </Row>
      <Row href="/settings/voice" icon={<RowIcon of={Mic} />} title="Voice notes">
        {voice && (voice.isSetUp ? 'On' : 'Off')}
      </Row>
      <Row href="/settings/calls" icon={<RowIcon of={AudioLines} />} title="Calls">
        {calls && { ready: 'On', getting: 'Downloading…', off: calls.why ? 'Didn’t download' : 'Off', unsupported: 'Off' }[calls.state]}
      </Row>
      <SwitchRow icon={<RowIcon of={Wrench} />} title="Show the work" checked={showsWork} onChange={setShowsWork} disabled={!profile} />
      <Row href="/settings/matrix" icon={<RowIcon of={MessageSquare} />} title="Matrix">
        {matrix === undefined ? null : matrix === 0 ? 'Off' : `${matrix} account${matrix > 1 ? 's' : ''}`}
      </Row>
      <Row href="/settings/phones" icon={<RowIcon of={Smartphone} />} title="Phones">
        {phones && (phones.length > 1 ? `${phones.length} phones` : (phones[0]?.name ?? 'None'))}
      </Row>
      <Row href="/settings/web" icon={<RowIcon of={Globe} />} title="Web access">
        {service && (service.publicUrl?.replace(/^https?:\/\//, '') ?? 'Off')}
      </Row>
      {children}
    </View>
  )
}
