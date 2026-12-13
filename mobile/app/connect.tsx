import { useState } from 'react'
import { AccessibilityInfo, View } from 'react-native'
import { KeyboardAwareScrollView } from 'react-native-keyboard-controller'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { host } from '@client/host'
import { Appear, Button, Input, Text } from '@ui'
import { ScanQrCode } from '@ui/icons'
import { Phone } from '../modules/phone'
import { connect } from '../src/connect'
import { LEFT } from '../src/host'
import { Logo } from '../src/logo'

const GUIDE = 'https://github.com/DaniGuardiola/igor/blob/main/docs/phone.md#a-web-address'

export default function Connect() {
  const insets = useSafeAreaInsets()
  const [address, setAddress] = useState(() => host.store.get(LEFT.address)?.replace('https://', '') ?? '')
  const [problem, setProblem] = useState(() => host.store.get(LEFT.problem))
  const [isConnecting, setConnecting] = useState(false)

  const type = (text: string) => {
    setAddress(text)
    setProblem(null)
  }
  const go = async () => {
    if (!address.trim() || isConnecting) return
    setProblem(null)
    setConnecting(true)
    // the code is in another app, and Android may not keep this one
    host.store.set(LEFT.address, address.trim())
    host.store.set(LEFT.problem, null)
    const { name, problem } = await connect(address)
    setAddress(name)
    setProblem(problem)
    setConnecting(false)
    if (problem) AccessibilityInfo.announceForAccessibility(problem)
  }
  // It only fills the field: whoever made the code, the person sees the address before anything is asked there.
  const scan = async () => {
    const text = await Phone.scan().catch(() => host.error('Couldn’t open the scanner'))
    if (text) type(text.replace(/^https:\/\/|\/$/g, ''))
  }
  return (
    <KeyboardAwareScrollView
      keyboardShouldPersistTaps="handled"
      bottomOffset={152}
      contentContainerStyle={{ flexGrow: 1, justifyContent: 'center', paddingTop: insets.top + 24, paddingBottom: insets.bottom + 24, paddingHorizontal: 24 }}
    >
      <View className="w-full max-w-[400px] self-center">
        <View className="items-center">
          <Logo size={64} />
          <Text heading className="mt-6 text-center text-[26px] leading-snug font-semibold tracking-tight">
            Connect to your igor
          </Text>
        </View>
        <View className="mt-8 justify-center">
          <Input value={address} onChange={type} label="Address" placeholder="igor.example.com" kind="url" disabled={isConnecting} onSubmit={() => void go()} className="pr-14" />
          <View className="absolute right-1.5">
            <Button variant="quiet" size="icon" icon={ScanQrCode} label="Scan" disabled={isConnecting} onPress={() => void scan()} />
          </View>
        </View>
        {problem ? (
          <Appear key={problem} className="mt-3">
            <Text className="text-[14px] text-destructive">{problem}</Text>
          </Appear>
        ) : null}
        <View className="mt-4 gap-2">
          <Button size="lg" loading={isConnecting} disabled={!address.trim()} onPress={() => void go()}>
            Connect
          </Button>
          <Button variant="ghost" size="lg" href={GUIDE}>
            Get an address
          </Button>
        </View>
      </View>
    </KeyboardAwareScrollView>
  )
}
