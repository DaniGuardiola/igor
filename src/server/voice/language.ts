import { dlopen } from 'bun:ffi'
import path from 'node:path'
import fs from 'node:fs'
import { execFileSync } from 'node:child_process'
import { IS_APP, paths } from '../config'

export type Language = 'en' | 'es'

// The signed app ships the helper. Source checkouts compile it only on first multilingual use.
function library() {
  if (IS_APP) return path.join(paths.repo, 'voice/language.dylib')
  const file = path.join(paths.repo, 'build/voice/language.dylib')
  const source = path.join(paths.repo, 'src/server/voice/language.swift')
  if ((fs.statSync(file, { throwIfNoEntry: false })?.mtimeMs ?? 0) < fs.statSync(source).mtimeMs) {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    execFileSync('/usr/bin/swiftc', ['-O', '-emit-library', source, '-o', file])
  }
  return file
}
let cached: ReturnType<typeof openLibrary> | undefined
export function loadLanguage(file?: string) {
  if (file) return openLibrary(file)
  return (cached ??= openLibrary(library()))
}
function openLibrary(file: string) {
  const lib = dlopen(file, { igor_language: { args: ['ptr'], returns: 'i32' }, igor_spanish_number: { args: ['f64', 'ptr', 'i32'], returns: 'i32' } })
  return {
    detect(text: string, last: Language): Language {
      const id = lib.symbols.igor_language(Buffer.from(text + '\0'))
      return id === 1 ? 'en' : id === 2 ? 'es' : last
    },
    number(n: number) {
      const buf = Buffer.alloc(512)
      const count = lib.symbols.igor_spanish_number(n, buf, buf.length)
      return count ? buf.toString('utf8', 0, count) : String(n)
    },
  }
}
export type Router = ReturnType<typeof loadLanguage>

/** The language this is clearly in; null: it's too short, or can't be told */
export function languageOf(router: Pick<Router, 'detect'>, text: string): Language | null {
  const found = router.detect(text, 'en')
  return found === router.detect(text, 'es') ? found : null
}

const months = 'enero febrero marzo abril mayo junio julio agosto septiembre octubre noviembre diciembre'.split(' ')
export function spanish(text: string, number: Router['number']) {
  return text
    .replace(/\b(\d{4})-(0[1-9]|1[0-2])-(\d\d)\b/g, (_, y, m, d) => `${+d} de ${months[+m - 1]} de ${y}`)
    .replace(/\b(\d{1,2})\/(0?[1-9]|1[0-2])\/(\d{4})\b/g, (_, d, m, y) => `${d} de ${months[+m - 1]} de ${y}`)
    .replace(/\b(\d{1,2}):([0-5]\d)\b/g, (_, h, m) => (+h === 1 ? 'una' : String(+h)) + (+m ? ' y ' + Number(m) : ' en punto'))
    .replace(/([€$])\s*(\d[\d.,]*\d|\d)/g, '$2 $1')
    .replace(/\s?€/g, ' euros')
    .replace(/\s?\$/g, ' dólares')
    .replace(/\s?%/g, ' por ciento')
    .replace(/\b(?:\d{1,3}(?:\.\d{3})+|\d+)(?:,\d+)?\b/g, (s) => {
      const [whole, frac] = s.replaceAll('.', '').split(',')
      const digits = (v: string) => [...v].map((x) => number(+x)).join(' ')
      return (whole.length > 8 || /^0\d/.test(whole) ? digits(whole) : number(+whole)) + (frac ? ' coma ' + digits(frac) : '')
    })
    .replace(/\buno euros\b/g, 'un euro')
    .replace(/\buno dólares\b/g, 'un dólar')
}
