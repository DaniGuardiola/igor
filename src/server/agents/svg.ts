// SVG avatars (drawn by an assistant or uploaded by the owner) are rebuilt from an allowlist: a small
// strict XML reader keeps known drawing elements and attributes and drops everything else (scripts,
// foreignObject, images, links, animations, event handlers, external references). What comes out is
// re-serialized from scratch, so nothing the reader didn't understand survives. Served with a strict
// CSP too (see http/server.ts), as a second line of defence.

export const SVG_MAX_BYTES = 64 * 1024

export class SvgError extends Error {}

const ELEMENTS = new Set([
  'svg',
  'g',
  'defs',
  'title',
  'desc',
  'symbol',
  'use',
  'path',
  'rect',
  'circle',
  'ellipse',
  'line',
  'polyline',
  'polygon',
  'text',
  'tspan',
  'textPath',
  'linearGradient',
  'radialGradient',
  'stop',
  'clipPath',
  'mask',
  'pattern',
  'marker',
  'style',
  'filter',
  'feGaussianBlur',
  'feOffset',
  'feBlend',
  'feColorMatrix',
  'feComposite',
  'feFlood',
  'feMerge',
  'feMergeNode',
  'feDropShadow',
  'feMorphology',
  'feTurbulence',
  'feDisplacementMap',
  'feComponentTransfer',
  'feFuncR',
  'feFuncG',
  'feFuncB',
  'feFuncA',
])

const ATTRIBUTES = new Set([
  'id',
  'class',
  'style',
  'd',
  'x',
  'y',
  'x1',
  'y1',
  'x2',
  'y2',
  'cx',
  'cy',
  'r',
  'rx',
  'ry',
  'fx',
  'fy',
  'fr',
  'width',
  'height',
  'viewBox',
  'preserveAspectRatio',
  'points',
  'transform',
  'pathLength',
  'fill',
  'fill-opacity',
  'fill-rule',
  'stroke',
  'stroke-width',
  'stroke-linecap',
  'stroke-linejoin',
  'stroke-dasharray',
  'stroke-dashoffset',
  'stroke-opacity',
  'stroke-miterlimit',
  'opacity',
  'color',
  'display',
  'visibility',
  'overflow',
  'vector-effect',
  'paint-order',
  'shape-rendering',
  'mix-blend-mode',
  'isolation',
  'offset',
  'stop-color',
  'stop-opacity',
  'gradientUnits',
  'gradientTransform',
  'spreadMethod',
  'clip-path',
  'clip-rule',
  'clipPathUnits',
  'mask',
  'maskUnits',
  'maskContentUnits',
  'filter',
  'filterUnits',
  'primitiveUnits',
  'patternUnits',
  'patternContentUnits',
  'patternTransform',
  'markerWidth',
  'markerHeight',
  'markerUnits',
  'refX',
  'refY',
  'orient',
  'marker-start',
  'marker-mid',
  'marker-end',
  'font-family',
  'font-size',
  'font-weight',
  'font-style',
  'text-anchor',
  'dominant-baseline',
  'alignment-baseline',
  'letter-spacing',
  'word-spacing',
  'text-decoration',
  'dx',
  'dy',
  'rotate',
  'textLength',
  'lengthAdjust',
  'startOffset',
  'method',
  'spacing',
  'side',
  'stdDeviation',
  'in',
  'in2',
  'result',
  'mode',
  'operator',
  'k1',
  'k2',
  'k3',
  'k4',
  'values',
  'type',
  'flood-color',
  'flood-opacity',
  'lighting-color',
  'baseFrequency',
  'numOctaves',
  'seed',
  'stitchTiles',
  'scale',
  'xChannelSelector',
  'yChannelSelector',
  'radius',
  'tableValues',
  'slope',
  'intercept',
  'amplitude',
  'exponent',
  'version',
  'xml:space',
  'href',
  'xlink:href',
  'xmlns',
  'xmlns:xlink',
])

const SVG_NS = 'http://www.w3.org/2000/svg'
const XLINK_NS = 'http://www.w3.org/1999/xlink'

/** url(#id) is the only kind of url() allowed in a value */
const URL_FN = /url\s*\(([^)]*)\)/gi
const LOCAL_URL = /^\s*['"]?#[\w.:-]+['"]?\s*$/
const BAD_CSS = /@import|expression\s*\(|javascript:|behavior\s*:|-moz-binding|\\|<\//i

/**
 * CSS functions that fetch something without url() (image-set, image, src, cross-fade), and any
 * backslash: presentation attributes are parsed as CSS, where an escape like `u\72l(` spells url(
 */
const FETCHING_CSS = /\\|image-set|\bimage\s*\(|\bsrc\s*\(|cross-fade/i

function safeValue(v: string): boolean {
  if (/javascript:|data:|vbscript:/i.test(v)) return false
  if (FETCHING_CSS.test(v)) return false
  for (const m of v.matchAll(URL_FN)) if (!LOCAL_URL.test(m[1])) return false
  return true
}

function safeCss(css: string): boolean {
  return !BAD_CSS.test(css) && safeValue(css)
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }

function decode(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#[0-9]+|[a-z]+);/gi, (_m, e: string) => {
    if (e[0] === '#') {
      const code = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : ''
    }
    return ENTITIES[e.toLowerCase()] ?? ''
  })
}

const escText = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
const escAttr = (s: string) => escText(s).replace(/"/g, '&quot;')

interface Node {
  name: string
  attrs: [string, string][]
  children: (Node | string)[]
}

const NAME_RE = /^[A-Za-z_][\w:.-]*/

/** Parse a strict subset of XML. Throws SvgError on anything it doesn't understand. */
function parse(src: string): Node {
  let i = 0
  const root: Node = { name: '#root', attrs: [], children: [] }
  const stack: Node[] = [root]
  const fail = (why: string): never => {
    throw new SvgError(`That isn't an SVG picture I can use (${why}).`)
  }
  while (i < src.length) {
    const lt = src.indexOf('<', i)
    if (lt === -1) {
      stack[stack.length - 1].children.push(decode(src.slice(i)))
      break
    }
    if (lt > i) stack[stack.length - 1].children.push(decode(src.slice(i, lt)))
    i = lt
    if (src.startsWith('<!--', i)) {
      const end = src.indexOf('-->', i + 4)
      if (end === -1) fail('an unclosed comment')
      i = end + 3
      continue
    }
    if (src.startsWith('<?xml', i) && stack.length === 1 && !root.children.some((c) => typeof c !== 'string')) {
      const end = src.indexOf('?>', i)
      if (end === -1) fail('an unclosed declaration')
      i = end + 2
      continue
    }
    if (src.startsWith('<!', i) || src.startsWith('<?', i)) fail('DOCTYPE, CDATA and processing instructions are not allowed')
    if (src.startsWith('</', i)) {
      const m = NAME_RE.exec(src.slice(i + 2))
      if (!m) fail('a broken closing tag')
      const name = m![0]
      const end = src.indexOf('>', i)
      if (end === -1) fail('a broken closing tag')
      const top = stack.pop()
      if (!top || top.name !== name || stack.length === 0) fail(`</${name}> doesn't match`)
      i = end + 1
      continue
    }
    // opening tag
    const m = NAME_RE.exec(src.slice(i + 1))
    if (!m) fail('a broken tag')
    const node: Node = { name: m![0], attrs: [], children: [] }
    i += 1 + node.name.length
    let selfClosing = false
    while (true) {
      while (i < src.length && /\s/.test(src[i])) i++
      if (i >= src.length) fail('an unclosed tag')
      if (src.startsWith('/>', i)) {
        selfClosing = true
        i += 2
        break
      }
      if (src[i] === '>') {
        i++
        break
      }
      const an = NAME_RE.exec(src.slice(i))
      if (!an) fail('a broken attribute')
      const attr = an![0]
      i += attr.length
      while (/\s/.test(src[i] ?? '')) i++
      if (src[i] !== '=') fail(`attribute ${attr} has no value`)
      i++
      while (/\s/.test(src[i] ?? '')) i++
      const q = src[i]
      if (q !== '"' && q !== "'") fail(`attribute ${attr} isn't quoted`)
      const end = src.indexOf(q, i + 1)
      if (end === -1) fail(`attribute ${attr} isn't closed`)
      const raw = src.slice(i + 1, end)
      if (raw.includes('<')) fail(`attribute ${attr} has a "<"`)
      node.attrs.push([attr, decode(raw)])
      i = end + 1
    }
    stack[stack.length - 1].children.push(node)
    if (!selfClosing) stack.push(node)
  }
  if (stack.length !== 1) fail(`<${stack[stack.length - 1].name}> isn't closed`)
  const elements = root.children.filter((c): c is Node => typeof c !== 'string')
  if (root.children.some((c) => typeof c === 'string' && c.trim())) fail('text outside the picture')
  if (elements.length !== 1 || elements[0].name !== 'svg') fail('it needs exactly one <svg> root')
  return elements[0]
}

function cleanAttrs(node: Node): [string, string][] {
  const out: [string, string][] = []
  const seen = new Set<string>()
  for (const [name, value] of node.attrs) {
    if (!ATTRIBUTES.has(name) || seen.has(name)) continue
    if (name === 'xmlns' || name === 'xmlns:xlink') continue // set below
    if (name === 'href' || name === 'xlink:href') {
      if (!/^#[\w.:-]+$/.test(value.trim())) continue
    } else if (name === 'style') {
      if (!safeCss(value)) continue
    } else if (!safeValue(value)) continue
    seen.add(name)
    out.push([name, value])
  }
  return out
}

function serialize(node: Node, depth: number): string {
  if (depth > 40) throw new SvgError('That SVG is nested too deeply.')
  const attrs = cleanAttrs(node)
  let inner = ''
  if (node.name === 'style') {
    const css = node.children.filter((c): c is string => typeof c === 'string').join('')
    if (!safeCss(css)) return ''
    inner = escText(css)
  } else {
    for (const c of node.children) {
      if (typeof c === 'string') inner += escText(c)
      else if (ELEMENTS.has(c.name)) inner += serialize(c, depth + 1)
      // anything else (script, foreignObject, image, a, animate, …) is dropped with its content
    }
  }
  if (depth === 0) {
    attrs.unshift(['xmlns', SVG_NS])
    if (attrs.some(([n]) => n === 'xlink:href') || inner.includes(' xlink:href=')) attrs.splice(1, 0, ['xmlns:xlink', XLINK_NS])
  }
  const open = `<${node.name}${attrs.map(([n, v]) => ` ${n}="${escAttr(v)}"`).join('')}`
  return inner ? `${open}>${inner}</${node.name}>` : `${open}/>`
}

/**
 * Validate and rebuild an SVG. Returns the clean markup (≤ SVG_MAX_BYTES) or throws SvgError with a
 * message the assistant or the owner can act on.
 */
export function sanitizeSvg(input: string): string {
  if (typeof input !== 'string' || !input.trim()) throw new SvgError('The SVG is empty.')
  if (Buffer.byteLength(input) > SVG_MAX_BYTES) throw new SvgError(`The SVG is too big (${Math.round(SVG_MAX_BYTES / 1024)} KB max). Draw it with fewer, simpler shapes.`)
  const root = parse(input.trim().replace(/^﻿/, ''))
  const out = serialize(root, 0)
  if (Buffer.byteLength(out) > SVG_MAX_BYTES) throw new SvgError(`The SVG is too big (${Math.round(SVG_MAX_BYTES / 1024)} KB max).`)
  if (!/<(path|rect|circle|ellipse|line|polyline|polygon|text|use)\b/.test(out)) throw new SvgError('The SVG has nothing to show (no shapes or text).')
  return out
}
