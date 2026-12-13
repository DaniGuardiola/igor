import { requireNativeView } from 'expo'
import { StatusBar } from 'expo-status-bar'
import { Modal, StyleSheet, useWindowDimensions, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { Path, Svg } from 'react-native-svg'
import { haptic, Icon, Press } from '@ui'
import { X } from '@ui/icons'

const Camera = requireNativeView<{ style: object; onScan: (e: { nativeEvent: { text: string } }) => void }>('Scanner')

/** The camera, until it sees a QR code. `onEnd`: the text in it; null when they go back. */
export function Scanner({ open, onEnd }: { open: boolean; onEnd: (text: string | null) => void }) {
  const insets = useSafeAreaInsets()
  const { width, height } = useWindowDimensions()
  const side = Math.min(width, height) * 0.64
  const left = (width - side) / 2
  const top = (height - side) / 2
  const scanned = (text: string) => {
    haptic('yes')
    onEnd(text)
  }
  return (
    <Modal visible={open} statusBarTranslucent navigationBarTranslucent animationType="fade" onRequestClose={() => onEnd(null)}>
      <StatusBar style="light" />
      <View style={{ flex: 1, backgroundColor: 'black' }}>
        <Camera style={StyleSheet.absoluteFill} onScan={(e) => scanned(e.nativeEvent.text)} />
        <Svg width={width} height={height} style={StyleSheet.absoluteFill} pointerEvents="none">
          <Path d={`M0 0H${width}V${height}H0Z${square(left, top, side)}`} fillRule="evenodd" fill="black" fillOpacity={0.5} />
          <Path d={square(left, top, side)} fill="none" stroke="white" strokeWidth={3} />
        </Svg>
        <View style={{ position: 'absolute', top: insets.top + 8, left: insets.left + 8 }}>
          <Press label="Close" onPress={() => onEnd(null)} className="size-12 items-center justify-center">
            <Icon of={X} className="size-6 text-white" />
          </Press>
        </View>
      </View>
    </Modal>
  )
}

/** with corners as round as igor's mark */
function square(x: number, y: number, side: number) {
  const r = side * 0.2
  const s = side - 2 * r
  return `M${x + r} ${y}h${s}a${r} ${r} 0 0 1 ${r} ${r}v${s}a${r} ${r} 0 0 1 ${-r} ${r}h${-s}a${r} ${r} 0 0 1 ${-r} ${-r}v${-s}a${r} ${r} 0 0 1 ${r} ${-r}Z`
}
