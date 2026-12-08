// A stand-in for the Mac app around the welcome page, to work on that page in a browser (`bun dev:web`):
//   /welcome.html                    the first start
//   /welcome.html?current=here       opened to change it, from this Mac's igor
//   /welcome.html?current=elsewhere  … from one elsewhere; &exists: this Mac has one, too
// Addresses with "nobody" or "other" in them don't work, and &fail makes this Mac's igor not start.
import type { Shell } from '../welcome/shell'

const q = new URLSearchParams(location.search)
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))

export const fakeShell: Shell = {
  async state() {
    const current = q.get('current')
    if (!current) await wait(1200)
    return {
      machine: 'Sam’s MacBook Air',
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
    if (address.includes(' ')) throw new Error('That isn’t a web address. igor’s address looks like igor.example.com.')
    if (address.includes('nobody')) throw new Error('Nobody answers at nobody.example.com. Is the address right, and is the computer igor runs on awake?')
    if (address.includes('other')) throw new Error('Something answers at other.example.com, but it isn’t igor.')
    console.log('the app shows', address)
  },
  async back() {
    console.log('the app goes back')
  },
}
