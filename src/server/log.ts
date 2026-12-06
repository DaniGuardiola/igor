import fs from 'node:fs'
import path from 'node:path'
import { paths } from './config'

type Level = 'debug' | 'info' | 'warn' | 'error'
let stream: fs.WriteStream | null = null

function out(level: Level, scope: string, msg: string, extra?: unknown) {
  const line = `${new Date().toISOString()} ${level.toUpperCase().padEnd(5)} [${scope}] ${msg}${
    extra === undefined ? '' : ' ' + (extra instanceof Error ? extra.stack ?? extra.message : safeJson(extra))
  }`
  if (level !== 'debug' || process.env.IGOR_DEBUG) console.log(line)
  // `node --test` runs: keep test noise out of the real ~/.igor/logs/igor.log
  if (process.env.NODE_TEST_CONTEXT) return
  try {
    if (!stream) {
      stream = fs.createWriteStream(path.join(paths.logs, 'igor.log'), { flags: 'a' })
      stream.on('error', () => {
        stream = null
      })
    }
    stream.write(line + '\n')
  } catch {}
}

function safeJson(v: unknown) {
  try {
    return JSON.stringify(v)
  } catch {
    return String(v)
  }
}

export function logger(scope: string) {
  return {
    debug: (m: string, e?: unknown) => out('debug', scope, m, e),
    info: (m: string, e?: unknown) => out('info', scope, m, e),
    warn: (m: string, e?: unknown) => out('warn', scope, m, e),
    error: (m: string, e?: unknown) => out('error', scope, m, e),
  }
}
export type Logger = ReturnType<typeof logger>
