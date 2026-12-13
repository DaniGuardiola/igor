import Reanimated, { FadeIn, FadeOut } from 'react-native-reanimated'
import { withUniwind } from 'uniwind'
import { useConnection } from '@client/connection'
import { Button, Text, View } from './ui/base'
import { signInAgain } from './connect'

const Fade = withUniwind(Reanimated.View)

/** igor doesn't answer. It comes back by itself, and then this goes; unless the sign-in in front of it is over. In a box with a place, over what's there. */
export function Reconnecting() {
  const now = useConnection()
  return now === 'here' ? null : (
    <Fade key={now} entering={FadeIn.duration(200)} exiting={FadeOut.duration(200)} pointerEvents="box-none" className="absolute inset-x-0 top-1 z-10 items-center">
      {now === 'signed-out' ? (
        <View className="rounded-full bg-popover shadow-float">
          <Button variant="outline" size="sm" onPress={() => void signInAgain()}>
            Signed out · Sign in
          </Button>
        </View>
      ) : (
        <View role="status" className="rounded-full border border-border bg-popover px-3 py-1 shadow-float">
          <Text className="text-[12.5px] font-medium text-muted-foreground">Reconnecting…</Text>
        </View>
      )}
    </Fade>
  )
}
