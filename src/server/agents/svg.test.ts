import { test } from 'node:test'
import assert from 'node:assert/strict'
import { SVG_MAX_BYTES, SvgError, sanitizeSvg } from './svg'

const face = '<svg viewBox="0 0 100 100"><circle cx="50" cy="50" r="40" fill="url(#g)"/><defs><linearGradient id="g"><stop offset="0" stop-color="#f90"/></linearGradient></defs></svg>'

test('a plain drawing passes and gets the SVG namespace', () => {
  const out = sanitizeSvg(face)
  assert.match(out, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" viewBox="0 0 100 100">/)
  assert.match(out, /<circle cx="50" cy="50" r="40" fill="url\(#g\)"\/>/)
  assert.match(out, /<stop offset="0" stop-color="#f90"\/>/)
  // idempotent
  assert.equal(sanitizeSvg(out), out)
})

test('scripts, foreignObject, images, links, animations and handlers are dropped', () => {
  const out = sanitizeSvg(
    `<?xml version="1.0"?><!-- hi --><svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)" viewBox="0 0 10 10">
      <script>alert(1)</script>
      <foreignObject><div xmlns="http://www.w3.org/1999/xhtml">x</div></foreignObject>
      <image href="https://evil.example/x.png"/>
      <a href="javascript:alert(1)"><rect width="1" height="1"/></a>
      <rect width="10" height="10" onclick="x()" fill="red"><animate attributeName="href" to="javascript:alert(1)"/><set attributeName="fill" to="blue"/></rect>
      <use href="https://evil.example/s.svg#a"/><use xlink:href="#ok"/>
      <path d="M0 0L10 10" style="fill:url(https://evil.example/a)" stroke="url(http://x/y)"/>
      <style>@import url(https://evil.example/a.css); rect{fill:red}</style>
      <style>rect{stroke:blue}</style>
    </svg>`,
  )
  for (const bad of ['script', 'alert', 'foreignObject', '<image', '<a ', 'onclick', 'onload', 'animate', '<set', 'evil.example', '@import'])
    assert.ok(!out.includes(bad), `${bad} is gone: ${out}`)
  assert.match(out, /<rect width="10" height="10" fill="red"\/>/)
  assert.match(out, /<use xlink:href="#ok"\/>/)
  assert.match(out, /xmlns:xlink="http:\/\/www\.w3\.org\/1999\/xlink"/)
  assert.match(out, /<path d="M0 0L10 10"\/>/, 'unsafe style and stroke dropped, the shape kept')
  assert.match(out, /<style>rect\{stroke:blue\}<\/style>/)
})

test('text is escaped and entities decoded only to safe characters', () => {
  const out = sanitizeSvg('<svg viewBox="0 0 10 10"><text x="1" y="5">a &lt;b&gt; &amp; &#65; &unknown;</text></svg>')
  assert.match(out, /<text x="1" y="5">a &lt;b&gt; &amp; A <\/text>/)
})

test('broken or hostile documents are refused with a reason', () => {
  const bad = [
    '',
    'not svg',
    '<html><body/></html>',
    '<svg><rect/>',
    '<svg><rect></svg>',
    '<!DOCTYPE svg [<!ENTITY x "y">]><svg><rect/></svg>',
    '<svg><![CDATA[x]]><rect/></svg>',
    '<svg><rect width=1/></svg>',
    '<svg/><svg/>',
    '<svg viewBox="0 0 1 1"></svg>', // nothing to show
    '<svg><script>alert(1)</script></svg>',
  ]
  for (const b of bad) assert.throws(() => sanitizeSvg(b), SvgError, b)
  assert.throws(() => sanitizeSvg(`<svg><rect/>${' '.repeat(SVG_MAX_BYTES)}</svg>`), /too big/)
})

test('values that fetch without url() are dropped (CSS escapes, image-set, image, src, cross-fade)', () => {
  const out = sanitizeSvg(
    `<svg viewBox="0 0 10 10">
      <rect width="1" height="1" fill="u\\72l(https://evil.example/x)"/>
      <rect width="2" height="2" style="mask-image:image-set('https://evil.example/x' 1x)"/>
      <rect width="3" height="3" style="background:image(&quot;https://evil.example&quot;)"/>
      <rect width="4" height="4" style="background:cross-fade(src('https://evil.example'), red)"/>
      <style>rect{mask-image:image-set("https://evil.example/x" 1x)}</style>
      <circle cx="5" cy="5" r="4" fill="#123"/>
    </svg>`,
  )
  for (const bad of ['evil.example', 'image-set', 'image(', '\\72', 'cross-fade', '<style'])
    assert.ok(!out.includes(bad), `${bad} is gone: ${out}`)
  assert.match(out, /<rect width="1" height="1"\/>/)
  assert.match(out, /<circle cx="5" cy="5" r="4" fill="#123"\/>/)
})
