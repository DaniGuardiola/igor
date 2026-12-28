// igor's UI in a browser (client/host.ts)
import { toast } from 'sonner'
import { setCallLine } from '@client/call'
import { setHost } from '@client/host'
import { openLine } from './call-line'
import { readLocal, writeLocal } from './storage'

const awake = () => document.visibilityState === 'visible'

setHost({
  address: '',
  headers: () => ({}),
  awake,
  onAwake(fn) {
    const tell = () => fn(awake())
    document.addEventListener('visibilitychange', tell)
    window.addEventListener('online', tell)
    return () => {
      document.removeEventListener('visibilitychange', tell)
      window.removeEventListener('online', tell)
    }
  },
  error: (message) => void toast.error(message),
  undo: (message, back) => void toast(message, { position: 'bottom-right', duration: 6000, action: { label: 'Undo', onClick: back } }),
  // only a phone is on that list
  removed() {},
  cache: null,
  store: { get: readLocal, set: writeLocal },
})

setCallLine(openLine)
