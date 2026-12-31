// A call from the phone. Its line, the microphone and the voice are native (modules/phone, CallLine.kt), so that it goes on with
// the screen off; what the browser has instead is src/web/lib/call-line.ts.
import type { Agent } from '@shared/types'
import type { CallToServer } from '@shared/voice'
import { hangUp, setCallLine, type OnCall } from '@client/call'
import { keys, queryClient } from '@client/queries'
import { Call } from '../modules/phone'
import { mayRecord } from './chat/recorder'

setCallLine(async (on, isLoud) => {
  // no more words for it: they just said no, or were led to the settings
  if (!(await mayRecord())) throw new Error('')
  const hello = on.hello() as Extract<CallToServer, { type: 'start' }>
  const agent = queryClient.getQueryData<Agent[]>(keys.agents)?.find((a) => a.mainThreadId === hello.threadId)
  const listeners = [
    Call.addListener('message', (e) => on.onMessage(JSON.parse(e.what))),
    Call.addListener('broken', () => on.onBroken()),
    Call.addListener('lost', (e) => on.onLost(e.what)),
    Call.addListener('hungUp', hangUp),
    Call.addListener('sound', (e) => on.onSound((e.what || null) as OnCall['sound'])),
  ]
  const close = () => {
    for (const l of listeners) l.remove()
    Call.close()
  }
  try {
    const who = { name: agent?.name ?? 'igor', avatar: agent?.avatar ?? null, folder: agent?.folder ?? '', path: agent ? `/a/${agent.slug}` : '/' }
    await Call.open(who, JSON.stringify(hello), isLoud)
  } catch {
    close()
    throw new Error('Couldn’t start the microphone.')
  }
  return {
    send(m) {
      // JavaScript may sleep when the line breaks: what's said then is there already
      if (m.type === 'hands') Call.hello(JSON.stringify({ ...hello, hands: m.hands }))
      Call.send(JSON.stringify(m))
    },
    mute: (isMuted) => Call.mute(isMuted),
    loud: (isLoud) => Call.loud(isLoud),
    loudness: () => Math.min(1, Call.loudness() * 2),
    close,
  }
})
