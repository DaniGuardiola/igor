// From what an assistant writes to what is said: whole sentences, as soon as there is one, without what only makes sense on a screen.
// English: numbers, times and money are spelled out here where the voice would trip over them.

import { spanish, type Router } from './language'
import type { MessagePart } from '@shared/types'

/** From one letter of a text to another, spaces not counted: they differ between what streams and what is stored */
export type Stretch = [from: number, to: number]
export const letters = (text: string) => text.replace(/\s/g, '').length

/** The texts of a message, marked with how much of each they heard, when they missed its end. */
export function markHeard(parts: MessagePart[], missed: Stretch[]): MessagePart[] {
  let at = 0
  return parts.map((p) => {
    if (p.type !== 'text' || p.private) return p
    const [begin, end] = [at, (at += letters(p.text))]
    const { heard: _, ...plain } = p
    const from = Math.min(...missed.filter(([a, b]) => a < end && b >= end).map(([a]) => a))
    if (from >= end) return plain
    // whole words
    let i = 0
    for (let left = Math.max(0, from - begin); i < p.text.length && (left > 0 || /\s/.test(p.text[i])); i++) if (!/\s/.test(p.text[i])) left--
    if (from <= begin) i = 0
    else if (i < p.text.length && !/\s/.test(p.text[i - 1])) i = p.text.slice(0, i).search(/\S*$/)
    // not in the middle of a link, or of what is bold
    for (const m of p.text.matchAll(/\[[^\]\n]*\]\([^)\s]*\)|(\*\*|__|~~|`)[^\n]+?\1/g)) if (m.index < i && i < m.index + m[0].length) i = m.index
    return { ...plain, heard: i }
  })
}

/** Longer than this without a full stop: a clause will do. */
const LONG = 160
const ENDS = /[.!?…]["'”’)\]]*(?=\s)|\n+/g
/** a full stop that ends nothing */
const ABBREVIATION = /(?:^|[\s(])(?:mr|mrs|ms|dr|prof|sr|jr|st|vs|etc|e\.g|i\.e|no|approx|dept|inc|ltd|co|[a-z])\.$/i

/** Cuts text that is still being written into sentences. */
export class Sentences {
  private rest = ''
  /** inside ``` … ``` */
  private code = false

  /** what is whole now */
  add(delta: string): string[] {
    this.rest += delta
    const out: string[] = []
    for (;;) {
      const fence = this.rest.indexOf('```')
      if (this.code) {
        if (fence < 0) {
          this.rest = this.rest.slice(-2)
          return out
        }
        this.rest = this.rest.slice(fence + 3)
        this.code = false
        continue
      }
      const cut = this.cut(fence < 0 ? this.rest : this.rest.slice(0, fence))
      if (cut) {
        out.push(this.rest.slice(0, cut))
        this.rest = this.rest.slice(cut)
        continue
      }
      if (fence < 0) return out
      if (fence && this.rest.slice(0, fence).trim()) out.push(this.rest.slice(0, fence))
      this.rest = this.rest.slice(fence + 3)
      this.code = true
    }
  }

  /** … and what is left when nothing more comes */
  end(): string[] {
    const left = this.code ? '' : this.rest
    this.rest = ''
    this.code = false
    return left.trim() ? [left] : []
  }

  private cut(text: string): number {
    ENDS.lastIndex = 0
    for (let m = ENDS.exec(text); m; m = ENDS.exec(text)) {
      const at = m.index + m[0].length
      const before = text.slice(0, at)
      // "3. Milk", "Dr. Who"
      if (!m[0].startsWith('\n') && (ABBREVIATION.test(before) || /(^|\n)\s*\d+\.$/.test(before))) continue
      // "at 9 a.m. on Friday" goes on, "at 9 a.m. Then" doesn't
      if (/\b[ap]\.m\.$/i.test(before) && !/^\s+[^\s\p{Ll}]/u.test(text.slice(at))) continue
      if (before.trim()) return at
    }
    if (text.length < LONG) return 0
    const clause = text.slice(0, LONG).match(/^[^]*[,;:](?=\s)/)
    return clause && clause[0].length > 40 ? clause[0].length : 0
  }
}

const ONES = 'zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen'.split(' ')
const TENS = '  twenty thirty forty fifty sixty seventy eighty ninety'.split(' ')

/** a whole number, in words */
export function inWords(n: number): string {
  for (const [size, name] of [
    [1e12, 'trillion'],
    [1e9, 'billion'],
    [1e6, 'million'],
  ] as const)
    if (n >= size) return `${inWords(Math.floor(n / size))} ${name}${n % size ? `${n % size < 100 ? ' and' : ''} ${inWords(n % size)}` : ''}`
  if (n < 20) return ONES[n]
  if (n < 100) return TENS[Math.floor(n / 10)] + (n % 10 ? `-${ONES[n % 10]}` : '')
  if (n < 1_000) return `${ONES[Math.floor(n / 100)]} hundred${n % 100 ? ` and ${inWords(n % 100)}` : ''}`
  return `${inWords(Math.floor(n / 1_000))} thousand${n % 1_000 ? `${n % 1_000 < 100 ? ' and' : ''} ${inWords(n % 1_000)}` : ''}`
}

const year = (n: number) => (n >= 2000 && n < 2010 ? inWords(n) : `${inWords(Math.floor(n / 100))} ${n % 100 ? (n % 100 < 10 ? `oh ${ONES[n % 100]}` : inWords(n % 100)) : 'hundred'}`)

function time(h: number, m: number, half?: string) {
  const noon = half ? (/^p/i.test(half) ? ' PM' : ' AM') : h > 12 || h === 0 ? (h >= 12 ? ' PM' : ' AM') : ''
  const hour = inWords(h % 12 || 12)
  return `${hour}${m ? ` ${m < 10 ? `oh ${ONES[m]}` : inWords(m)}` : noon ? '' : " o'clock"}${noon}`
}

const COIN: Record<string, [string, string, string]> = { $: ['dollar', 'dollars', 'cents'], '€': ['euro', 'euros', 'cents'], '£': ['pound', 'pounds', 'pence'] }
const SIZES: Record<string, string> = { k: 'thousand', m: 'million', bn: 'billion', b: 'billion', tn: 'trillion' }
const sizeOf = (s: string) => SIZES[s.toLowerCase()] ?? s.toLowerCase()
const MONTHS = 'January February March April May June July August September October November December'.split(' ')
const digitByDigit = (d: string) => [...d].map((x) => ONES[Number(x)]).join(' ')
const money = (sign: string, whole: string, part?: string) => {
  const n = Number(whole.replace(/,/g, ''))
  const [one, many, small] = COIN[sign]
  return `${number(whole)} ${n === 1 ? one : many}${Number(part) ? ` and ${inWords(Number(part))} ${Number(part) === 1 && small === 'cents' ? 'cent' : small}` : ''}`
}
function number(digits: string): string {
  const [whole, part] = digits.replace(/,/g, '').split('.')
  // a phone number, a code: one by one
  if ((whole.length > 6 && !digits.includes(',')) || whole.length > 15 || (whole.length > 1 && whole.startsWith('0'))) return digitByDigit(whole)
  return inWords(Number(whole)) + (part ? ` point ${digitByDigit(part)}` : '')
}

/** One sentence as it is written → as it is said. Empty: there's nothing to say. */
export function spoken(text: string, es?: Router): string {
  let t = text
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/<?https?:\/\/(?:www\.)?([^\s/>)]+)[^\s>)]*>?/g, (_, host: string) => host.replace(/[.,]$/, ''))
    .replace(/`([^`]*)`/g, '$1')
    // a table: its cells, without the line under its head
    .replace(/^\s*\|?[\s:|-]*---[\s:|-]*$/gm, ' ')
    .replace(/^\s*\|(.*)\|\s*$/gm, (_, row: string) => row.split('|').join(', '))
    .replace(/^\s{0,3}#{1,6}\s+/gm, '')
    .replace(/^\s*(?:[-*+•]|\d+[.)])\s+/gm, '')
    .replace(/^\s*>\s?/gm, '')
    .replace(/(\*\*|__|~~)(.+?)\1/g, '$2')
    .replace(/(^|[\s(])[*_](\S(?:.*?\S)?)[*_](?=[\s).,!?:;]|$)/g, '$1$2')
    .replace(/\p{Extended_Pictographic}|\p{Regional_Indicator}|\p{Emoji_Modifier}|\u200D|\uFE0F|\u20E3/gu, '')
  if (es) t = spanish(t, es.number)
  else
    t = t
      // 2026-12-28
      .replace(/\b(\d{4})-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])\b/g, (_, y, m, d) => `${MONTHS[Number(m) - 1]} ${Number(d)}, ${y}`)
      // 555-123-4567, +1 (555) 123-4567
      .replace(/(?<![\d.,])(\+\d{1,3}[\s-])?(?:\((\d{2,4})\)\s?|(\d{3})[-.\s])(\d{3})[-.\s](\d{4})(?!\d|[.,]\d)/g, (_, land, a, b, c, d) =>
        [land && `plus ${digitByDigit(land.replace(/\D/g, ''))}`, digitByDigit(a ?? b), digitByDigit(c), digitByDigit(d)].filter(Boolean).join(', '),
      )
      // $1.5 million, $20k
      .replace(/([$€£])\s?(\d[\d,]*(?:\.\d+)?)\s?(k|m|bn|b|tn|thousand|million|billion|trillion)\b/gi, (_, s, n, size) => `${number(n)} ${sizeOf(size)} ${COIN[s][1]}`)
      .replace(/\b(\d[\d,]*(?:\.\d+)?)(k|bn)\b/g, (_, n, size) => `${number(n)} ${sizeOf(size)}`)
      // 4.0.2
      .replace(/\b\d+(?:\.\d+){2,}\b/g, (v) => v.split('.').map(number).join(' point '))
      // 2–3 PM, 12:30–13:30
      .replace(/(\d)\s?[–-]\s?(?=\d{1,2}:\d{2}\b)/g, '$1 to ')
      .replace(/\b(\d{1,2}(?::\d{2})?)\s?[–-]\s?(?=\d{1,2}(?::\d{2})?\s?[ap]\.?m\b)/gi, '$1 to ')
      .replace(/([$€£])\s?(\d[\d,]*)(?:\.(\d{2}))?(?![\d.]*\d)/g, (_, s, w, p) => money(s, w, p))
      .replace(/(\d{1,3}(?:,\d{3})+|\d+)(?:[.,](\d{2}))?\s?€/g, (_, w, p) => money('€', w, p))
      .replace(/\b(\d{1,2})[:.](\d{2})\s?([ap])\.?m\b\.?/gi, (_, h, m, half) => time(Number(h), Number(m), half))
      .replace(/\b(\d{1,2})\s?([ap])\.?m\b\.?/gi, (_, h, half) => time(Number(h), 0, half))
      .replace(/\b([01]?\d|2[0-3]):([0-5]\d)\b/g, (_, h, m) => time(Number(h), Number(m)))
      .replace(/(\d)\s?[–-]\s?(?=[\d$€£])/g, '$1 to ')
      .replace(/(\d)(?:st|nd|rd|th)\b/g, (m) => m)
      .replace(/(\d)\s?%/g, '$1 percent')
      .replace(/(\d)\s?°(?:\s?([CF])\b)?/g, (_, d, u) => `${d} degrees${u === 'F' ? ' Fahrenheit' : ''}`)
      .replace(/\b(km|mi|m)\/(h|s)\b/g, (_, a, b) => `${{ km: 'kilometres', mi: 'miles', m: 'metres' }[a as string]} per ${b === 'h' ? 'hour' : 'second'}`)
      .replace(/\b(?:and|either)\/or\b/gi, 'or')
      .replace(/\b(1[1-9]\d\d|20\d\d)\b(?![.,]\d|\s?(?:dollars|euros|pounds|percent))/g, (_, y) => year(Number(y)))
      .replace(/\b\d[\d,]*(?:\.\d+)?\b(?!(?:st|nd|rd|th)\b)/g, (d) => number(d))
      .replace(/\s&\s/g, ' and ')
      .replace(/\s\/\s|(?<=[a-z])\/(?=[a-z])/gi, ' or ')
      .replace(/\s[–—]\s|—/g, ', ')
  t = t
    .replace(/[*_~#|<>{}\\^=]+/g, ' ')
    .replace(/\s+([,.!?;:])/g, '$1')
    .replace(/\s+/g, ' ')
    .trim()
  // the voice stops better at a full stop
  if (/[\p{L}\p{N}]$/u.test(t)) t += '.'
  return /[\p{L}\p{N}]/u.test(t) ? t : ''
}
