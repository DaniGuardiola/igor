import type { MessagePart } from '@shared/types'
import { api } from '@client/api'
import { formatBytes } from '@client/format'
import { Icon, Link, Picture, Sound, Text, View } from '@ui'
import { FileText } from '@ui/icons'

/** HEIC, which phones take them in, only some browsers can draw */
export const isPicture = (mime: string) => /^image\/(?!hei[cf])/.test(mime)

/** `inRow`: a picture next to others. `uri`: where this device has it, while igor doesn't. */
export function FilePart({ fileId, name, mime, size, inRow, uri }: Omit<Extract<MessagePart, { type: 'file' }>, 'type'> & { inRow?: boolean; uri?: string }) {
  const url = uri ?? api.fileUrl(fileId)
  if (isPicture(mime)) return <Picture src={url} name={name} inRow={inRow} />
  if (mime.startsWith('audio/')) return <Sound src={url} name={name} />
  return (
    <Link href={url} download={name} className="w-80 max-w-full flex-row items-center gap-3 rounded-xl border border-border bg-card px-3 py-2.5 shadow-soft transition-colors hover:bg-accent">
      <View className="size-9 shrink-0 items-center justify-center rounded-lg bg-muted">
        <Icon of={FileText} className="size-[18px] text-muted-foreground" />
      </View>
      <View className="min-w-0 shrink grow">
        <Text className="truncate text-[14px] font-medium">{name}</Text>
        <Text className="text-[12px] text-muted-foreground">{formatBytes(size)}</Text>
      </View>
    </Link>
  )
}
