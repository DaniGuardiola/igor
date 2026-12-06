// igor's ports on this machine: its own, and two for the computer's screen (the one people see, and the
// container's). When nobody chose them and another program has one, igor takes another by itself: a person who just
// installed an app shouldn't have to know what a port is.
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
  const { port, computer } = settings()
  for (let p = 7440; p < 7500; p++) if (![port, computer.viewPort, computer.streamPort].includes(p) && !(await taken(p))) yield p
}

/** The computer's screen gets another port between igor and the container. Nobody else knows it, so nobody minds. */
export async function moveStreamPort(taken = isTaken): Promise<boolean> {
  const port = (await freePorts(taken).next()).value
  if (port) updateSettings({ computer: { streamPort: port } })
  return !!port
}

/** Three that are the same can't work, whoever wrote that down: igor's own stays. */
export async function separatePorts(taken = isTaken) {
  if (settings().computer.viewPort === settings().port) {
    const port = (await freePorts(taken).next()).value
    if (port) updateSettings({ computer: { viewPort: port } })
  }
  const { port, computer } = settings()
  if ([port, computer.viewPort].includes(computer.streamPort)) await moveStreamPort(taken)
}

/**
 * Save other ports for the ones that are taken, unless somebody chose them (a tunnel may lead there). Only
 * the server that has the home does this: then whoever has the port isn't an igor of this home.
 * Returns whether igor's own port can be used now. (The container's own is settled when it is made: while
 * igor restarts, the container itself has it. computer/computer.ts)
 */
export async function settlePorts(taken = isTaken): Promise<boolean> {
  await separatePorts(taken)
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
