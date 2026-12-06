// `igor computer shell`: the Computer page's terminal, in this one. It is the same session: what runs in it is
// there too, and goes on when this end leaves.
import WebSocket from 'ws'
import { TERMINAL_PATH } from '@shared/api'
import { socket, type Connection } from '@shared/client'
import type { TerminalClientMessage, TerminalServerMessage } from '@shared/types'
import { CliError, note, plain } from './terminal'

/** what tmux turned on and can't turn off any more when the connection goes: mouse, other screen, hidden cursor */
const RESET = '\x1b[?1000l\x1b[?1002l\x1b[?1003l\x1b[?1006l\x1b[?2004l\x1b[?1049l\x1b[?25h\x1b[0m'

export async function shell(c: Connection): Promise<void> {
  const { stdin, stdout } = process
  if (!stdin.isTTY || !stdout.isTTY) throw new CliError('A shell needs a terminal.', 2)
  const { url, headers } = socket(c, `${TERMINAL_PATH}?cols=${stdout.columns}&rows=${stdout.rows}&once=1`)
  const ws = new WebSocket(url, { headers })
  const send = (m: TerminalClientMessage) => ws.readyState === ws.OPEN && ws.send(JSON.stringify(m))
  const resize = () => send({ type: 'resize', cols: stdout.columns, rows: stdout.rows })
  let problem: string | null = null
  let opened = false
  note('Opening a shell in the assistants\' computer. "exit" leaves it.')
  try {
    await new Promise<void>((resolve) => {
      ws.on('message', (data, binary) => {
        if (binary) return void stdout.write(data as Buffer)
        const m = JSON.parse(String(data)) as TerminalServerMessage
        if (m.type === 'ready') {
          opened = true
          stdin.setRawMode(true)
          stdin.on('data', (d) => send({ type: 'input', data: d.toString('utf8') }))
          stdout.on('resize', resize)
          resize()
        } else if (m.type === 'error') problem = m.message
        else if (m.type === 'exit' && m.code) problem = m.reason ?? `The shell ended with code ${m.code}.`
      })
      ws.on('unexpected-response', (_, res) => {
        problem = `igor answered ${res.statusCode}.`
        ws.terminate()
        resolve()
      })
      ws.on('error', (e) => {
        problem ??= e.message
      })
      ws.on('close', (code) => {
        if (opened && code !== 1000 && !problem) problem = 'The connection was lost. What ran in the shell goes on.'
        resolve()
      })
    })
  } finally {
    if (opened) stdout.write(RESET)
    stdin.setRawMode(false)
    stdin.pause()
    stdin.removeAllListeners('data')
    stdout.off('resize', resize)
  }
  if (problem) throw new CliError(plain(problem))
}
