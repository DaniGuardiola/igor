import { useState } from 'react'
import { LIST } from '@screens/look'
import { Button, Confirm, Row, Section, Segmented, SwitchRow, View } from '@ui'
import { Moon, Sun, SunMoon } from '@ui/icons'
import { Phone } from '../modules/phone'
import { disconnect } from './connect'
import { changeNotifications, useMayNotify, useMayRing } from './notifications'
import { setTheme, useThemePref, type ThemePref } from './theme'
import { update, useNewerVersion, VERSION } from './version'

const THEMES: { value: ThemePref; label: string; icon: typeof Sun }[] = [
  { value: 'system', label: 'System', icon: SunMoon },
  { value: 'light', label: 'Light', icon: Sun },
  { value: 'dark', label: 'Dark', icon: Moon },
]

/** Settings → This phone: what's only about the app on it */
export function ThisPhone() {
  return (
    <>
      <Notifications />
      <Section title="Theme">
        <Segmented label="Theme" value={useThemePref()} onChange={setTheme} options={THEMES} />
      </Section>
      <Version />
      <Disconnect />
    </>
  )
}

function Notifications() {
  const isOn = useMayNotify()
  const mayRing = useMayRing()
  const [hides, setHides] = useState(Phone.hidesText)
  return (
    <View className={LIST}>
      <SwitchRow title="Notifications" checked={isOn} onChange={() => void changeNotifications()} />
      {isOn ? (
        <SwitchRow
          title="Show what they say"
          checked={!hides}
          onChange={(shows) => {
            setHides(!shows)
            void Phone.hideText(!shows)
          }}
        />
      ) : null}
      {isOn && !mayRing ? <Row title="Calls on the locked screen" detail="Android doesn’t let them take the whole screen yet" onPress={() => Phone.letRing()} /> : null}
    </View>
  )
}

function Version() {
  const newer = useNewerVersion()
  return (
    <View className={`mt-6 ${LIST}`}>
      <Row title={newer ? 'Update' : 'Version'} onPress={newer ? () => update(newer) : undefined}>
        {newer ?? VERSION}
      </Row>
    </View>
  )
}

function Disconnect() {
  const [asked, setAsked] = useState(false)
  const [isLeaving, setLeaving] = useState(false)
  return (
    <View className="items-center pt-6">
      <Button variant="destructive-ghost" onPress={() => setAsked(true)}>
        Disconnect
      </Button>
      <Confirm
        open={asked}
        onClose={() => setAsked(false)}
        title="Disconnect from igor?"
        text="This phone forgets your chats, and what isn’t sent yet."
        action="Disconnect"
        destructive
        loading={isLeaving}
        onConfirm={() => {
          setLeaving(true)
          void disconnect()
        }}
      />
    </View>
  )
}
