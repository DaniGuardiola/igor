import { ImagePlus } from 'lucide-react'
import { useRef } from 'react'
import { toast } from 'sonner'
import { AgentAvatar } from './ui/avatar'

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

export function AvatarPicker({ name, value, onChange, size = 72, className }: { name: string; value: string | null; onChange: (v: string | null) => void; size?: number; className?: string }) {
  const input = useRef<HTMLInputElement>(null)
  return (
    <div className="flex shrink-0 flex-col items-center gap-1.5">
      <button type="button" onClick={() => input.current?.click()} aria-label="Upload a picture" className="group relative rounded-full outline-none focus-visible:ring-[3px] focus-visible:ring-ring">
        <AgentAvatar name={name} src={value} size={size} className={className} />
        <span className="absolute inset-0 flex items-center justify-center rounded-full bg-black/40 text-white opacity-0 transition-opacity group-hover:opacity-100">
          <ImagePlus className="size-5" strokeWidth={1.75} />
        </span>
      </button>
      {value ? (
        <button type="button" onClick={() => onChange(null)} className="text-[12px] text-muted-foreground hover:text-foreground">
          Remove
        </button>
      ) : (
        <button type="button" onClick={() => input.current?.click()} className="text-[12px] text-muted-foreground hover:text-foreground">
          Add photo
        </button>
      )}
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
    </div>
  )
}
