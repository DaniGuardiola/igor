// Their picture: one from this device, or one they had before.
import { useState } from 'react'
import type { Agent } from '@shared/types'
import { useAgentAvatars } from '@client/queries'
import { useSaveAgent } from '@client/save-agent'
import { Avatar, Button, Icon, Image, pickAvatar, Press, Sheet, View } from '@ui'
import { ImagePlus } from '@ui/icons'

export function PictureButton({ agent }: { agent: Agent }) {
  const save = useSaveAgent(agent.id)
  const [open, setOpen] = useState(false)
  const earlier = (useAgentAvatars(agent.id).data ?? []).filter((o) => o.url !== agent.avatar)
  const use = (avatar: string | null) => {
    setOpen(false)
    if (avatar !== agent.avatar) save.mutate({ avatar })
  }
  const pick = async () => {
    const picture = await pickAvatar()
    if (picture) use(picture)
  }
  // nothing to choose from yet: straight to this device's
  const hasSome = !!agent.avatar || earlier.length > 0
  return (
    <>
      <Press label="Change the picture" onPress={() => (hasSome ? setOpen(true) : void pick())} className="relative rounded-full">
        <Avatar name={agent.name} src={agent.avatar} colorOf={agent.folder} size={80} />
        <View className="absolute -right-1 -bottom-1 size-7 items-center justify-center rounded-full border border-border bg-card shadow-soft">
          <Icon of={ImagePlus} className="size-3.5 text-muted-foreground" />
        </View>
      </Press>
      <Sheet
        open={open}
        onClose={() => setOpen(false)}
        title="Picture"
        footer={
          <>
            {agent.avatar ? (
              <Button variant="ghost" onPress={() => use(null)}>
                Remove
              </Button>
            ) : null}
            <Button icon={ImagePlus} onPress={() => void pick()}>
              Choose another
            </Button>
          </>
        }
      >
        <View className="flex-row flex-wrap gap-3 py-1">
          {agent.avatar ? <Avatar name={agent.name} src={agent.avatar} colorOf={agent.folder} size={72} /> : null}
          {earlier.map((o) => (
            <Press key={o.url} label={o.kind === 'drawn' ? 'Use their drawing' : 'Use this earlier one'} onPress={() => use(o.url)} className="rounded-full opacity-70 hover:opacity-100">
              <Image src={o.url} className="size-[72px] rounded-full border border-border object-cover" />
            </Press>
          ))}
        </View>
      </Sheet>
    </>
  )
}
