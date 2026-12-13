import assert from 'node:assert/strict'
import { test } from 'node:test'
import { withViewExtras } from './view-extras'
import { closeUp, settle, zoomAt, type Fit } from './view-zoom'

/** the 1440x900 screen on an upright phone */
const phone: Fit = { width: 375, height: 234.375, pageWidth: 375, pageHeight: 700 }

test('the picture never leaves a gap at one side only, and stays between 1 and 4 times its size', () => {
  assert.deepEqual(settle({ scale: 1, x: 50, y: 0 }, phone), { scale: 1, x: 0, y: (700 - 234.375) / 2 }, 'smaller than the page: in its middle')
  assert.deepEqual(settle({ scale: 4, x: 30, y: 30 }, phone), { scale: 4, x: 0, y: 0 })
  assert.deepEqual(settle({ scale: 4, x: -5_000, y: -5_000 }, phone), { scale: 4, x: 375 - 1_500, y: 700 - 937.5 })
  assert.equal(settle({ scale: 9, x: 0, y: 0 }, phone).scale, 4)
  assert.equal(settle({ scale: 0.2, x: 0, y: 0 }, phone).scale, 1)
})

test('zooming keeps what is under the fingers there', () => {
  const from = { scale: 1.5, x: -40, y: 20 }
  const to = zoomAt(from, 3, 200, 300)
  const under = (p: typeof from) => [(200 - p.x) / p.scale, (300 - p.y) / p.scale]
  assert.deepEqual(under(to), under(from))
})

test('an upright phone starts as high as its page', () => {
  assert.equal(closeUp(phone) * phone.height, 700)
  assert.equal(closeUp({ ...phone, pageHeight: 100 }), 1)
})

test('the view’s page gets the zoom as a script that parses', () => {
  const html = withViewExtras('<html><head></head><body></body></html>')
  for (const [, script] of html.matchAll(/<script>([\s\S]*?)<\/script>/g)) assert.doesNotThrow(() => new Function(script!))
  const scripts = [...html.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/g)].map((m) => m[1])
  assert.ok(scripts.some((s) => s.includes('function settle') && s.includes('overlayInput')))
  for (const s of scripts) assert.doesNotThrow(() => new Function(s))
})
