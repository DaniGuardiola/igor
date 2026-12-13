import Reanimated, { interpolate, useAnimatedProps, type SharedValue } from 'react-native-reanimated'
import { Circle, Rect, Svg } from 'react-native-svg'
import { useCSSVariable } from 'uniwind'

const useColors = () => useCSSVariable(['--color-primary', '--color-brand', '--color-primary-foreground']) as string[]

/** igor's mark: a calm ring with a dot — an eye that's paying attention. The splash screen has it, too (assets/splash-*.png). */
export function Logo({ size }: { size: number }) {
  const [box, ring, dot] = useColors()
  return (
    <Svg viewBox="0 0 64 64" width={size} height={size} accessible={false}>
      <Rect width="64" height="64" rx="18" fill={box} />
      <Circle cx="32" cy="32" r="13" fill="none" strokeWidth="5" stroke={ring} />
      <Circle cx="32" cy="32" r="4.5" fill={dot} />
    </Svg>
  )
}

const Drawn = Reanimated.createAnimatedComponent(Circle)
/** a little more than the ring's length, 81.7 */
const ROUND = 82

/** The eye closes and opens again: `ring` and `dot` go from 0 to 1, and it's the whole mark at both ends. */
export function DrawnLogo({ size, ring, dot }: { size: number; ring: SharedValue<number>; dot: SharedValue<number> }) {
  const [boxColor, ringColor, dotColor] = useColors()
  // once around it's gone, twice around it's there again
  const ringProps = useAnimatedProps(() => ({ strokeDashoffset: -2 * ROUND * ring.get() }))
  const dotProps = useAnimatedProps(() => {
    const open = Math.abs(1 - 2 * dot.get())
    return { r: interpolate(open, [0, 1], [2.25, 4.5]), opacity: open }
  })
  return (
    <Svg viewBox="0 0 64 64" width={size} height={size} accessible={false}>
      <Rect width="64" height="64" rx="18" fill={boxColor} />
      <Drawn animatedProps={ringProps} cx="32" cy="32" r="13" fill="none" strokeWidth="5" stroke={ringColor} strokeLinecap="round" strokeDasharray={[ROUND, ROUND]} rotation={-90} origin="32, 32" />
      <Drawn animatedProps={dotProps} cx="32" cy="32" fill={dotColor} />
    </Svg>
  )
}
