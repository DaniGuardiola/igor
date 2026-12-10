import { ImagePlus } from 'lucide-react'
import { useRef, type ReactNode } from 'react'
import { toast } from 'sonner'
import { AgentAvatar } from './ui/avatar'
import { Button } from './ui/button'

/** Downscale an image file to a square-ish 256px JPEG data URL. */
export async function imageToDataUrl(file: File, size = 256): Promise<string> {
  const url = URL.createObjectURL(file)
  try {
    const img = new Image()
    img.src = url
    await img.decode()
    const s = Math.min(img.naturalWidth, img.naturalHeight)
    const canvas = document.createElement('canvas')
    canvas.width = size
    canvas.height = size
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('no canvas')
    ctx.drawImage(img, (img.naturalWidth - s) / 2, (img.naturalHeight - s) / 2, s, s, 0, 0, size, size)
    return canvas.toDataURL('image/jpeg', 0.88)
  } finally {
    URL.revokeObjectURL(url)
  }
}

/**
 * The picture, and a way to change it. `row`: what changes it is beside it (a form's first line), with `children` (earlier
 * pictures, say) under that; otherwise it's under the picture.
 */
export function AvatarPicker({
  name,
  value,
  onChange,
  size = 72,
  className,
  row = false,
  children,
}: {
  name: string
  value: string | null
  onChange: (v: string | null) => void
  size?: number
  className?: string
  row?: boolean
  children?: ReactNode
}) {
  const input = useRef<HTMLInputElement>(null)
  const file = (
    <input
      ref={input}
      type="file"
      accept="image/*"
      hidden
      onChange={async (e) => {
        const f = e.target.files?.[0]
        e.target.value = ''
        if (!f) return
        try {
          onChange(await imageToDataUrl(f))
        } catch {
          toast.error("Couldn't read that image.")
        }
      }}
    />
  )
  const picture = (
    <button
      type="button"
      onClick={() => input.current?.click()}
      aria-label="Upload a picture"
      className="group relative shrink-0 rounded-full outline-none focus-visible:ring-[3px] focus-visible:ring-ring"
    >
      <AgentAvatar name={name} src={value} size={size} className={className} />
      <span className="absolute inset-0 flex items-center justify-center rounded-full bg-black/40 text-white opacity-0 transition-opacity group-hover:opacity-100">
        <ImagePlus className="size-5" strokeWidth={1.75} />
      </span>
    </button>
  )
  if (row)
    return (
      <div className="flex items-center gap-4">
        {picture}
        <div className="flex min-w-0 flex-col items-start gap-2">
          <div className="flex gap-1">
            <Button type="button" variant="outline" size="sm" onClick={() => input.current?.click()}>
              {value ? 'Change photo' : 'Add photo'}
            </Button>
            {value ? (
              <Button type="button" variant="quiet" size="sm" onClick={() => onChange(null)}>
                Remove
              </Button>
            ) : null}
          </div>
          {children}
        </div>
        {file}
      </div>
    )
  return (
    <div className="flex shrink-0 flex-col items-center gap-1.5">
      {picture}
      {value ? (
        <button type="button" onClick={() => onChange(null)} className="text-[12px] text-muted-foreground hover:text-foreground">
          Remove
        </button>
      ) : (
        <button type="button" onClick={() => input.current?.click()} className="text-[12px] text-muted-foreground hover:text-foreground">
          Add photo
        </button>
      )}
      {file}
    </div>
  )
}
