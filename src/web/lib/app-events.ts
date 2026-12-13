// igor's events, for all of its tabs through one of them: a browser has six connections to an igor on its own machine, and
// an open chat needs one, too. Whoever has the lock listens and tells the others. When that tab is closed or crashes the
// browser gives the lock to the next one; when it only falls silent (a phone puts hidden tabs to sleep), one in front takes it.
import { openAppEvents, type Follow } from '@client/app-events'
import { host } from '@client/host'
import type { Stream, StreamStatus } from '@client/stream'

const NAME = 'igor.events'
/** longer than igor is ever quiet, pings included */
const SILENT = 45_000

type Word = { event: [data: unknown, name: string] } | { status: StreamStatus; awake: boolean } | { missed: true } | { who: true }

export function openSharedAppEvents(follow: Follow): Pick<Stream, 'close'> {
  // only where the browser trusts the address: https, or this machine
  if (!navigator.locks) return openAppEvents(follow)

  const tabs = new BroadcastChannel(NAME)
  const tell = (word: Word) => tabs.postMessage(word)
  let status: StreamStatus = 'connecting'
  let heard = Date.now()
  /** another tab listened before this one: what happened in between, nobody heard */
  let followed = false
  let isLeading = false
  let isClosed = false
  let turn = new AbortController()

  const take = (word: Exclude<Word, { who: true }>) => {
    if ('event' in word) follow.onEvent(...word.event)
    else if ('missed' in word) follow.onReconnect?.()
    else follow.onStatus?.((status = word.status))
  }
  const say = (word: Exclude<Word, { who: true }>) => {
    if (isClosed) return
    take(word)
    tell(word)
  }

  tabs.onmessage = ({ data: word }: MessageEvent<Word>) => {
    if ('who' in word) return void (isLeading && tell({ status, awake: host.awake() }))
    heard = Date.now()
    followed = true
    if (isLeading) return
    take(word)
    // a hidden tab's clock is slow: getting igor back is for one in front
    if ('status' in word && word.status === 'reconnecting' && !word.awake && host.awake()) void wait(true)
  }

  /** until this tab is gone, or another one takes over */
  const lead = (mine: AbortController) =>
    new Promise<void>((done) => {
      if (mine.signal.aborted) return done()
      isLeading = true
      const stream = openAppEvents({
        onEvent: (...event) => say({ event }),
        onStatus: (status) => {
          say({ status, awake: host.awake() })
          if (status === 'open' && followed) say({ missed: true })
          if (status === 'open') followed = false
        },
        onReconnect: () => say({ missed: true }),
      })
      mine.signal.addEventListener('abort', () => {
        isLeading = false
        stream.close()
        done()
      })
    })

  const wait = async (steal = false) => {
    turn.abort()
    const mine = (turn = new AbortController())
    try {
      await navigator.locks.request(NAME, steal ? { steal } : { signal: mine.signal }, () => lead(mine))
    } catch (e) {
      // another tab took it: this one is next in line again. A page that is being left gets another error, at once and every time
      if (mine === turn && !isClosed && (e as Error).name === 'AbortError') void wait()
    }
  }

  const look = () => {
    if (!isLeading && host.awake() && Date.now() - heard > SILENT) {
      heard = Date.now()
      followed = true
      void wait(true)
    }
  }
  const watch = setInterval(look, SILENT / 3)
  const offAwake = host.onAwake(look)
  void wait()
  tell({ who: true })

  return {
    close() {
      isClosed = true
      clearInterval(watch)
      offAwake()
      turn.abort()
      tabs.close()
    },
  }
}
