// One log, <home>/logs/igor.log. In a terminal igor writes it and prints it too; in the background the system
// sends everything igor prints there, so what Bun says when igor crashes is in the same place.
import fs from 'node:fs'
import { IS_SERVICE, IS_TEST, paths } from './config'

type Level = 'debug' | 'info' | 'warn' | 'error'
let stream: fs.WriteStream | null = null

function out(level: Level, scope: string, msg: string, extra?: unknown) {
  const line = `${new Date().toISOString()} ${level.toUpperCase().padEnd(5)} [${scope}] ${msg}${
    extra === undefined ? '' : ' ' + (extra instanceof Error ? extra.stack || `${extra.name}: ${extra.message}` : safeJson(extra))
  }`
  if (IS_SERVICE || level !== 'debug' || process.env.IGOR_DEBUG) console.log(line)
  // keep tests' noise out of the log
  if (IS_SERVICE || IS_TEST) return
  try {
    if (!stream) {
      stream = fs.createWriteStream(paths.log, { flags: 'a' })
      stream.on('error', () => {
        stream = null
      })
    }
    stream.write(line + '\n')
  } catch {}
}

const MAX_LOG_BYTES = 20 * 1024 * 1024

/** Keep the log from growing forever: one older file beside it. Emptied in place, because others have it open. */
export function trimLog(file = paths.log, max = MAX_LOG_BYTES) {
  try {
    if (fs.statSync(file).size <= max) return
    fs.copyFileSync(file, `${file}.1`)
    fs.truncateSync(file)
  } catch {}
}

/** Replace secret values (and any bearer) in text the owner or the logs may see. */
export function redact(text: string, secrets: string[] = []): string {
  let out = text
  for (const s of secrets) if (s.length >= 8) out = out.split(s).join('[redacted]')
  return out.replace(/(Bearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi, '$1[redacted]')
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
