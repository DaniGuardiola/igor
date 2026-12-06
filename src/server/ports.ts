// igor's two ports on this machine. When nobody chose them and another program has one, igor takes another by
// itself: a person who just installed an app shouldn't have to know what a port is.
import net from 'node:net'
import { savedSettings, settings, updateSettings } from './config'

/** Does something listen on it? On either address of "localhost": a browser would reach both. */
export async function isTaken(port: number): Promise<boolean> {
  const answers = (host: string) =>
    new Promise<boolean>((resolve) => {
      const s = net.connect({ port, host, timeout: 1_000 })
      const end = (yes: boolean) => {
        s.destroy()
        resolve(yes)
      }
      s.once('connect', () => end(true))
      s.once('error', () => end(false))
      s.once('timeout', () => end(false))
    })
  return (await Promise.all([answers('127.0.0.1'), answers('::1')])).some(Boolean)
}

async function* freePorts(taken: typeof isTaken) {
  for (let port = 7440; port < 7500; port++) if (!(await taken(port))) yield port
}

/**
 * Save other ports for the ones that are taken, unless somebody chose them (a tunnel may lead there). Only
 * the server that has the home does this: then whoever has the port isn't an igor of this home.
 * Returns whether igor's own port can be used now.
 */
export async function settlePorts(taken = isTaken): Promise<boolean> {
  const chosen = savedSettings()
  const free = freePorts(taken)
  if (!chosen.computer?.viewPort && (await taken(settings().computer.viewPort))) {
    const port = (await free.next()).value
    if (port) updateSettings({ computer: { viewPort: port } })
  }
  if (!(await taken(settings().port))) return true
  if (chosen.port) return false
  const port = (await free.next()).value
  if (!port) return false
  updateSettings({ port })
  return true
}
