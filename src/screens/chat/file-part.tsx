import type { MessagePart } from '@shared/types'
import { api } from '@client/api'
import { formatBytes } from '@client/format'
import { Icon, Link, Picture, Sound, Text, View } from '@ui'
import { Download, FileText } from '@ui/icons'

export function FilePart({ fileId, name, mime, size }: Omit<Extract<MessagePart, { type: 'file' }>, 'type'>) {
  const url = api.fileUrl(fileId)
  if (mime.startsWith('image/')) return <Picture src={url} name={name} />
  if (mime.startsWith('audio/')) return <Sound src={url} />
  return (
    <Link href={url} download={name} className="group max-w-sm flex-row items-center gap-3 rounded-xl border border-border bg-card px-3 py-2.5 shadow-soft transition-colors hover:bg-accent">
      <View className="size-9 shrink-0 items-center justify-center rounded-lg bg-muted">
        <Icon of={FileText} className="size-[18px] text-muted-foreground" />
      </View>
      <View className="min-w-0 shrink grow">
        <Text className="truncate text-[14px] font-medium">{name}</Text>
        <Text className="text-[12px] text-muted-foreground">{formatBytes(size)}</Text>
      </View>
      <Icon of={Download} className="size-4 text-subtle-foreground group-hover:text-foreground" />
    </Link>
  )
}
