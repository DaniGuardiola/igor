import type { MessagePart } from '@shared/types'
import { api } from '@client/api'
import { formatBytes } from '@client/format'
import { lookOf } from '@client/files'
import { Icon, Link, Picture, Sound, Text, View } from '@ui'
import { Archive, FileText, Film, Globe, Image, Table } from '@ui/icons'

/** HEIC, which phones take them in, only some browsers can draw */
export const isPicture = (mime: string) => /^image\/(?!hei[cf])/.test(mime)

const iconOf = (name: string, mime: string) => {
  if (mime.startsWith('image/')) return Image
  if (/\.(xlsx?|ods|numbers)$/i.test(name)) return Table
  if (/\.(zip|tar|t?gz|7z|rar)$/i.test(name)) return Archive
  const look = lookOf({ name, mime })
  return look === 'video' ? Film : look === 'table' ? Table : look === 'page' ? Globe : FileText
}

/** `inRow`: a picture next to others. `uri`: where this device has it, while igor doesn't. */
export function FilePart({ fileId, name, mime, size, inRow, uri }: Omit<Extract<MessagePart, { type: 'file' }>, 'type'> & { inRow?: boolean; uri?: string }) {
  const url = uri ?? api.fileUrl(fileId)
  if (isPicture(mime)) return <Picture src={url} name={name} inRow={inRow} />
  if (mime.startsWith('audio/')) return <Sound src={url} name={name} />
  return (
    <Link href={url} download={name} className="w-80 max-w-full flex-row items-center gap-3 rounded-xl border border-border bg-card px-3 py-2.5 shadow-soft transition-colors hover:bg-accent">
      <View className="size-9 shrink-0 items-center justify-center rounded-lg bg-muted">
        <Icon of={iconOf(name, mime)} className="size-[18px] text-muted-foreground" />
      </View>
      <View className="min-w-0 shrink grow">
        <Text className="truncate text-[14px] font-medium">{name}</Text>
        <Text className="text-[12px] text-muted-foreground">{formatBytes(size)}</Text>
      </View>
    </Link>
  )
}
