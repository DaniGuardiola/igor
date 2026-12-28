import { useLocalSearchParams } from 'expo-router'
import type { ReactNode } from 'react'
import { Matrix } from '@screens/settings/matrix'
import { Phones } from '@screens/settings/phones'
import { Providers } from '@screens/settings/providers'
import { Calls } from '@screens/settings/calls'
import { VoiceNotes } from '@screens/settings/voice'
import { WebAccess } from '@screens/settings/web-access'
import { You } from '@screens/settings/you'
import { go, Page } from '@ui'
import { IgorPage } from '../../src/igor-page'
import { signInAgain } from '../../src/connect'
import { ThisPhone } from '../../src/this-phone'

const again = (is: string | false) => (is ? `?again=${encodeURIComponent(is)}` : '')

const SECTIONS: Record<string, { title: string; body: () => ReactNode }> = {
  you: { title: 'You', body: () => <You /> },
  brains: { title: 'Providers', body: () => <Providers updates onOpen={(b, anew) => go(`/settings/connect/${b.id}?software=1${anew ? '&again=1' : ''}`)} /> },
  voice: { title: 'Voice notes', body: () => <VoiceNotes /> },
  calls: { title: 'Calls', body: () => <Calls /> },
  matrix: { title: 'Matrix', body: () => <Matrix onConnect={(id) => go(`/settings/connect/matrix${again(id ?? false)}`)} /> },
  phones: { title: 'Phones', body: () => <Phones /> },
  web: { title: 'Web access', body: () => <WebAccess /> },
  phone: { title: 'This phone', body: () => <ThisPhone /> },
}

export default function SettingsSection() {
  const { section } = useLocalSearchParams<{ section: string }>()
  const at = Object.hasOwn(SECTIONS, section) ? SECTIONS[section] : undefined
  // what's about the machine igor runs on is a page of igor's
  if (!at) return <IgorPage path={`/settings/${encodeURIComponent(section)}`} onSignIn={signInAgain} />
  return <Page title={at.title}>{at.body()}</Page>
}
