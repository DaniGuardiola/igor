import qrcode from 'qrcode-generator'

/** An address for a phone's camera. Dark on white in both themes: not every camera reads it the other way round. */
export function QrCode({ text }: { text: string }) {
  const code = qrcode(0, 'M')
  code.addData(text)
  code.make()
  const n = code.getModuleCount()
  let path = ''
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if (code.isDark(y, x)) path += `M${x} ${y}h1v1h-1z`
  return (
    <svg viewBox={`-3 -3 ${n + 6} ${n + 6}`} role="img" aria-label={`QR code of ${text}`} shapeRendering="crispEdges" className="size-44 rounded-2xl border bg-white">
      <path d={path} />
    </svg>
  )
}
