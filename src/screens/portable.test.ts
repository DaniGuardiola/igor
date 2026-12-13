// Shared screens use no class that a phone ignores and then looks broken without. What is only for a mouse (hover:) may go missing.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'

const NOT_ON_A_PHONE = [/(^|:)(inline|grid|space|divide)-/, /(^|:)(grid|flex|opacity-0)$/, /(^|:)(group|peer)-(?!hover:)/, /(^|:)(before|after|data-[^:]*|\[&[^:]*):/]
const bad = (c: string) => NOT_ON_A_PHONE.some((r) => r.test(c))

const strings = (code: string) => [...code.matchAll(/'([^'\n]*)'|"([^"\n]*)"|`([^`]*)`/g)].map((m) => m[1] ?? m[2] ?? m[3])

test('the classes of shared screens work on a phone', () => {
  const dir = import.meta.dirname
  const files = fs.readdirSync(dir, { recursive: true, encoding: 'utf8' }).filter((f) => /\.tsx?$/.test(f) && !f.endsWith('.test.ts'))
  const found = files.flatMap((f) =>
    strings(fs.readFileSync(path.join(dir, f), 'utf8'))
      .flatMap((s) => s.split(/\s+/))
      .filter(bad)
      .map((c) => `${f}: ${c}`),
  )
  assert.deepEqual(found, [])
})

test('what the client and the shared screens call is there on a phone', () => {
  const missing = /\.(toSorted|fromAsync)\(|Intl\.(Segmenter|RelativeTimeFormat|ListFormat|PluralRules|supportedValuesOf)/
  const found = ['screens', 'client', 'shared'].flatMap((part) => {
    const dir = path.join(import.meta.dirname, '..', part)
    const files = fs.readdirSync(dir, { recursive: true, encoding: 'utf8' }).filter((f) => /\.tsx?$/.test(f) && !f.endsWith('.test.ts'))
    return files.filter((f) => missing.test(fs.readFileSync(path.join(dir, f), 'utf8'))).map((f) => `${part}/${f}`)
  })
  assert.deepEqual(found, [])
})

test('which classes those are', () => {
  const no = [
    'flex',
    'grid',
    'sm:flex',
    'sm:grid-cols-2',
    'inline-flex',
    'space-y-2',
    'divide-y',
    'group-focus:ring',
    'peer-checked:flex-row',
    'before:hidden',
    'data-open:p-2',
    '[&_svg]:size-4',
    'opacity-0',
  ]
  const yes = ['flex-row', 'flex-1', 'sm:flex-row', 'group', 'group-hover:text-foreground', 'hover:bg-accent', 'opacity-70', 'size-[18px]', 'whitespace-nowrap']
  assert.deepEqual([...no, ...yes].filter(bad), no)
})
