// An assistant's picture, and the one button that changes it.
import { useEffect, useState } from 'react'
import { Avatar, Icon, pickAvatar, Press, View } from '@ui'
import { ImagePlus, X } from '@ui/icons'

/** What it is once nobody has typed for a moment. */
function useSettled(value: string): string {
  const [settled, setSettled] = useState(value)
  useEffect(() => {
    const t = setTimeout(setSettled, 600, value)
    return () => clearTimeout(t)
  }, [value])
  return settled
}

const BADGE = 'absolute -right-1 -bottom-1 size-7 items-center justify-center rounded-full border border-border bg-card shadow-soft'

/** `value`: a data: URL, or one of igor's addresses. Without one it's the name's letter, whose colour waits until the name is typed. */
export function AvatarPicker({ name, value, onChange, size = 88 }: { name: string; value: string | null; onChange: (v: string | null) => void; size?: number }) {
  const colorOf = useSettled(name.trim())
  const pick = async () => {
    const picture = await pickAvatar()
    if (picture) onChange(picture)
  }
  return (
    <View className="relative self-center">
      <Press label={value ? 'Change the picture' : 'Add a picture'} onPress={() => void pick()} className="rounded-full">
        <Avatar name={name} src={value} size={size} colorOf={colorOf} />
        {value ? null : (
          <View className={BADGE}>
            <Icon of={ImagePlus} className="size-3.5 text-muted-foreground" />
          </View>
        )}
      </Press>
      {value ? (
        <Press label="Remove the picture" onPress={() => onChange(null)} className={`${BADGE} hover:bg-accent`}>
          <Icon of={X} className="size-3.5 text-muted-foreground" />
        </Press>
      ) : null}
    </View>
  )
}
