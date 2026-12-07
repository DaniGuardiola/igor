import { spawn } from 'node:child_process'

function open(url: string): Promise<boolean> {
  const child = spawn(process.platform === 'darwin' ? '/usr/bin/open' : 'xdg-open', [url], { stdio: 'ignore' })
  return new Promise((resolve) => {
    child.on('error', () => resolve(false))
    child.on('close', (code) => resolve(code === 0))
  })
}

/** The browser of igor's own machine. An object, so that tests can be one. */
export const browser = { open }
