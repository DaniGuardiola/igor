import { useState } from 'react'
import { Confirm, Button, Section, Segmented, View } from '@ui'
import { Moon, Sun, SunMoon } from '@ui/icons'
import { disconnect } from './connect'
import { setTheme, useThemePref, type ThemePref } from './theme'

const THEMES: { value: ThemePref; label: string; icon: typeof Sun }[] = [
  { value: 'system', label: 'System', icon: SunMoon },
  { value: 'light', label: 'Light', icon: Sun },
  { value: 'dark', label: 'Dark', icon: Moon },
]

/** Settings → This phone: what's only about the app on it */
export function ThisPhone() {
  return (
    <>
      <Section title="Theme">
        <Segmented label="Theme" value={useThemePref()} onChange={setTheme} options={THEMES} />
      </Section>
      <Disconnect />
    </>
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
