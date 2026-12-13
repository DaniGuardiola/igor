// Getting to an igor and leaving it again: its address, the sign-in in front of it, and its list of phones.
import Constants from 'expo-constants'
import { getNetworkStateAsync } from 'expo-network'
import { complaint, look, typed } from '@client/address'
import { api } from '@client/api'
import { host } from '@client/host'
import { Phone } from '../modules/phone'
import { forget, getIgor, LEFT, setIgor, wake } from './host'
import { signIn } from './igor-page'

const looks = { headers: Phone.headers, isOnline: async () => !!(await getNetworkStateAsync()).isConnected }

/** Goes to the igor at what was typed. `name`: what that address really is. `problem`: why this phone isn't there; null when it is, or they left the sign-in. */
export async function connect(text: string): Promise<{ name: string; problem: string | null }> {
  const at = typed(text)
  if ('problem' in at) return { name: text, problem: at.problem }
  let { address, found } = await look(at.address, looks)
  const enter = () => {
    if (found.is !== 'igor') return
    for (const key of Object.values(LEFT)) host.store.set(key, null)
    setIgor({ address, id: null })
  }
  if (found.is === 'signIn') {
    const isIn = await signIn(address, async () => {
      ;({ address, found } = await look(address, looks))
      enter()
    })
    if (!isIn) return { name: nameOf(address), problem: null }
  } else enter()
  return { name: nameOf(address), problem: found.is === 'signIn' ? `${nameOf(address)} didn’t take the sign-in.` : complaint(address, found) }
}
const nameOf = (address: string) => address.replace('https://', '')

/** Onto igor's list of phones, so this one can be taken off it, too. At every start: it may not have worked before. */
export async function putOnList() {
  const igor = getIgor()
  if (!igor || igor.id) return
  const { id } = await api.addPhone((Constants.deviceName || 'Android').slice(0, 60)).catch(() => ({ id: null }))
  if (id) setIgor({ ...igor, id })
}

/** The session ended: what waits for it goes on afterwards. */
export async function signInAgain() {
  const igor = getIgor()
  if (!igor || !(await signIn(igor.address))) return false
  wake()
  return true
}

/** Leaves this igor, also when it can't be told. */
export async function disconnect() {
  const id = getIgor()?.id
  if (id) await api.removePhone(id).catch(() => {})
  await forget()
}
