import { Download, FileText } from 'lucide-react'
import { useState } from 'react'
import { api } from '@web/lib/api'
import { cn, formatBytes } from '@web/lib/utils'
import { Dialog } from '../ui/dialog'

export function FilePart({ fileId, name, mime, size, className }: { fileId: string; name: string; mime: string; size: number; className?: string }) {
  const [open, setOpen] = useState(false)
  const url = api.fileUrl(fileId)
  if (mime.startsWith('image/')) {
    return (
      <>
        <button
          type="button"
          onClick={() => setOpen(true)}
          className={cn('block overflow-hidden rounded-xl border bg-muted transition-opacity hover:opacity-90', className)}
          aria-label={`Open ${name}`}
        >
          <img src={url} alt={name} loading="lazy" className="max-h-72 max-w-full object-cover sm:max-w-sm" />
        </button>
        <Dialog open={open} onOpenChange={setOpen} title={name} className="sm:w-[min(960px,calc(100vw-2rem))]">
          <img src={url} alt={name} className="mx-auto max-h-[75dvh] rounded-lg object-contain" />
        </Dialog>
      </>
    )
  }
  if (mime.startsWith('audio/')) {
    return <audio controls src={url} className={cn('h-10 w-full max-w-sm', className)} preload="none" />
  }
  return (
    <a
      href={url}
      target="_blank"
      rel="noopener"
      download={name}
      className={cn(
        'group flex max-w-sm items-center gap-3 rounded-xl border bg-card px-3 py-2.5 shadow-soft transition-colors hover:bg-accent',
        className,
      )}
    >
      <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground">
        <FileText className="size-[18px]" strokeWidth={1.75} />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[14px] font-medium">{name}</span>
        <span className="block text-[12px] text-muted-foreground">{formatBytes(size)}</span>
      </span>
      <Download className="size-4 text-subtle-foreground group-hover:text-foreground" strokeWidth={1.75} />
    </a>
  )
}
