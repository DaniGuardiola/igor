import { Circle, Rect, Svg } from 'react-native-svg'
import { useCSSVariable } from 'uniwind'

/** igor's mark: a calm ring with a dot — an eye that's paying attention. */
export function Logo({ size }: { size: number }) {
  const [box, ring, dot] = useCSSVariable(['--color-primary', '--color-brand', '--color-primary-foreground']) as string[]
  return (
    <Svg viewBox="0 0 64 64" width={size} height={size} accessible={false}>
      <Rect width="64" height="64" rx="18" fill={box} />
      <Circle cx="32" cy="32" r="13" fill="none" strokeWidth="5" stroke={ring} />
      <Circle cx="32" cy="32" r="4.5" fill={dot} />
    </Svg>
  )
}
