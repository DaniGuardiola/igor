// igor's UI in a browser (client/host.ts)
import { toast } from 'sonner'
import { setHost } from '@client/host'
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
  store: { get: readLocal, set: writeLocal },
})
