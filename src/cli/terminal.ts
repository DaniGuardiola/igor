// Reading from and writing to the terminal igor's command runs in.
import fs from 'node:fs'
import readline from 'node:readline'
import tty from 'node:tty'

/** What went wrong, in plain words, and the exit code: 1 failed, 2 used wrongly, 3 igor isn't running. */
export class CliError extends Error {
  constructor(
    message: string,
    readonly code = 1,
  ) {
    super(message)
  }
}

/**
 * Assistants pass on text from web pages and mail. Printed as it is, it could move the cursor, rewrite what the
 * person sees or is asked, or change the terminal: only line breaks and tabs are let through.
 */
export const plain = (text: string) => text.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, '')

const colors = (stream: NodeJS.WriteStream) => !!stream.isTTY && !process.env.NO_COLOR && process.env.TERM !== 'dumb'
const style =
  (code: number) =>
  (text: string, stream: NodeJS.WriteStream = process.stdout) =>
    colors(stream) ? `\x1b[${code}m${text}\x1b[0m` : text
export const dim = style(2)
export const bold = style(1)

export const print = (line = '') => void process.stdout.write(`${line}\n`)
export const note = (line = '') => void process.stderr.write(`${line}\n`)

/** Wait with something to look at, on a terminal. */
export async function during<T>(text: string, work: () => Promise<T>): Promise<T> {
  if (!process.stderr.isTTY) return work()
  process.stderr.write(dim(text, process.stderr))
  try {
    return await work()
  } finally {
    process.stderr.write('\r\x1b[K')
  }
}

/** The person at the terminal, also when stdin is a file or a pipe. Null when there is nobody. */
function keyboard(): tty.ReadStream | null {
  if (process.stdin.isTTY) return process.stdin
  if (!process.stderr.isTTY) return null
  try {
    return new tty.ReadStream(fs.openSync('/dev/tty', 'r'))
  } catch {
    return null
  }
}

export const canAsk = () => process.stderr.isTTY && (process.stdin.isTTY || fs.existsSync('/dev/tty'))

/** A yes or no question. Anything but yes is a no; null when `signal` ended it, or there's nobody to ask. */
export async function askYesNo(question: string, signal?: AbortSignal): Promise<boolean | null> {
  const answer = await askText(`${question} [y/N]`, signal)
  return answer === null ? null : /^\s*y(es)?\s*$/i.test(answer)
}

export async function askText(question: string, signal?: AbortSignal): Promise<string | null> {
  const input = keyboard()
  if (!input) return null
  const rl = readline.createInterface({ input, output: process.stderr, terminal: true })
  try {
    return await new Promise<string | null>((resolve) => {
      signal?.addEventListener('abort', () => resolve(null), { once: true })
      rl.on('SIGINT', () => {
        resolve(null)
        process.kill(process.pid, 'SIGINT')
      })
      rl.on('close', () => resolve(null))
      rl.question(`${question} `, resolve)
    })
  } finally {
    rl.close()
    if (input !== process.stdin) input.destroy()
    else input.pause()
  }
}

/** What was piped in. With a question already there, a pipe that stays silent (a script, ssh) isn't waited for. */
export async function readStdin(optional: boolean): Promise<string> {
  const stdin = process.stdin
  if (stdin.isTTY) return ''
  const chunks: Buffer[] = []
  return new Promise((resolve, reject) => {
    const done = () => {
      clearTimeout(timer)
      stdin.removeAllListeners()
      // a pipe nobody closes would keep the program alive
      stdin.destroy()
      resolve(Buffer.concat(chunks).toString('utf8').trim())
    }
    const timer = optional ? setTimeout(done, 2_000) : undefined
    stdin.on('data', (d: Buffer) => {
      clearTimeout(timer)
      chunks.push(d)
    })
    stdin.on('end', done)
    stdin.on('error', (e: NodeJS.ErrnoException) => (e.code === 'EAGAIN' || e.code === 'EBADF' ? done() : reject(e)))
  })
}
