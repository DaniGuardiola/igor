// A stand-in for the Mac app around the welcome page, to work on that page in a browser (`bun dev:web`):
//   /welcome.html                    the first start
//   /welcome.html?current=here       opened to change it, from this Mac's igor
//   /welcome.html?current=elsewhere  … from one elsewhere; &exists: this Mac has one, too
// Addresses with closed, other, nobody, silent, offline or unsafe in them don't work, and &fail makes this Mac's igor not start.
import { complaint, typed } from '@client/address'
import type { Shell } from '../welcome/shell'

const q = new URLSearchParams(location.search)
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))

export const fakeShell: Shell = {
  async state() {
    const current = q.get('current')
    if (!current) await wait(1200)
    return {
      current: current === 'here' ? { kind: 'here' } : current ? { kind: 'elsewhere', address: 'https://igor.example.com' } : null,
      hereExists: current === 'here' || q.has('exists'),
    }
  },
  async here() {
    await wait(600)
    if (q.has('fail')) throw new Error('igor couldn’t be started: its files are missing from the app.')
    console.log('the app starts this Mac’s igor')
  },
  async elsewhere(address) {
    await wait(900)
    const there = typed(address)
    if ('problem' in there) throw new Error(there.problem)
    for (const is of ['closed', 'other', 'nobody', 'silent', 'offline', 'unsafe'] as const) if (address.includes(is)) throw new Error(complaint(there.address, { is })!)
    console.log('the app shows', address)
  },
  async back() {
    console.log('the app goes back')
  },
}
