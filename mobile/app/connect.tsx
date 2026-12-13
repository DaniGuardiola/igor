import { useState } from 'react'
import { AccessibilityInfo, View } from 'react-native'
import { KeyboardAwareScrollView } from 'react-native-keyboard-controller'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { host } from '@client/host'
import { Appear, Button, Input, Text } from '@ui'
import { ScanQrCode } from '@ui/icons'
import { connect } from '../src/connect'
import { Mark, Part, useEntrance } from '../src/entrance'
import { mayUseCamera } from '../src/files'
import { LEFT } from '../src/host'
import { Scanner } from '../src/scanner'

const GUIDE = 'https://github.com/DaniGuardiola/igor/blob/main/docs/phone.md#a-web-address'

export default function Connect() {
  const insets = useSafeAreaInsets()
  const [address, setAddress] = useState(() => host.store.get(LEFT.address)?.replace('https://', '') ?? '')
  const [problem, setProblem] = useState(() => host.store.get(LEFT.problem))
  const [isConnecting, setConnecting] = useState(false)
  const [isScanning, setScanning] = useState(false)
  // who was sent back here sees why at once
  const [plays] = useState(!problem)
  const time = useEntrance(plays)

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
  const scanned = (text: string | null) => {
    setScanning(false)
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
          <Mark time={time} />
          <Part time={time} order={0}>
            <Text heading className="mt-6 text-center text-[26px] leading-snug font-semibold tracking-tight">
              Connect to your igor
            </Text>
          </Part>
        </View>
        <Part time={time} order={1}>
          <View className="mt-8 justify-center">
            <Input value={address} onChange={type} label="Address" placeholder="igor.example.com" kind="url" disabled={isConnecting} onSubmit={() => void go()} className="pr-14" />
            <View className="absolute right-1.5">
              <Button variant="quiet" size="icon" icon={ScanQrCode} label="Scan" disabled={isConnecting} onPress={() => void mayUseCamera().then(setScanning)} />
            </View>
          </View>
        </Part>
        {problem ? (
          <Appear key={problem} className="mt-3">
            <Text className="text-[14px] text-destructive">{problem}</Text>
          </Appear>
        ) : null}
        <Part time={time} order={2}>
          <View className="mt-4 gap-2">
            <Button size="lg" loading={isConnecting} disabled={!address.trim()} onPress={() => void go()}>
              Connect
            </Button>
            <Button variant="ghost" size="lg" href={GUIDE}>
              Get an address
            </Button>
          </View>
        </Part>
      </View>
      <Scanner open={isScanning} onEnd={scanned} />
    </KeyboardAwareScrollView>
  )
}
