import assert from 'node:assert/strict'
import { test } from 'node:test'
import { entryOf, isMissingPart, isOutdated, mayReload, MissingPart } from './stale'

test('a part of the app that is gone after an update', () => {
  for (const said of [
    'Importing a module script failed.',
    'Failed to fetch dynamically imported module: http://localhost:7420/assets/settings-x.js',
    'error loading dynamically imported module: /assets/x.js',
    'Unable to preload CSS for /assets/x.css',
  ])
    assert.equal(isMissingPart(new TypeError(said)), true, said)
  assert.equal(isMissingPart(new TypeError("undefined is not an object (evaluating 'a.b')")), false)
  assert.equal(isMissingPart('x'), false)
  assert.equal(isMissingPart(new MissingPart('whatever the browser said')), true)
})

test('the page loads itself again once, not in a loop', () => {
  const kept = new Map<string, string>()
  const storage = { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) }
  assert.equal(mayReload(storage, 1_000_000), true)
  assert.equal(mayReload(storage, 1_030_000), false)
  assert.equal(mayReload(storage, 1_061_000), true, 'the next update')
  assert.equal(mayReload(null), false)
  assert.equal(mayReload({ getItem: () => null, setItem: () => {} }), false, 'it would go on forever')
})

test('a page knows that igor was updated since it was opened', async () => {
  const index = (name: string) => `<html><script>dark()</script>\n<script type="module" crossorigin src="/assets/${name}.js"></script></html>`
  const page = { querySelector: () => ({ getAttribute: () => '/assets/index-old.js' }) } as unknown as Document
  const answers = (body: string, status = 200) => (async () => new Response(body, { status })) as unknown as typeof fetch
  assert.equal(entryOf(index('index-old')), '/assets/index-old.js')
  assert.equal(await isOutdated(page, answers(index('index-old'))), false)
  assert.equal(await isOutdated(page, answers(index('index-new'))), true)
  assert.equal(await isOutdated(page, answers('<script type="module" src="https://sign.in/x.js"></script>')), false, 'a sign-in in front of it')
  assert.equal(await isOutdated(page, answers('Not signed in', 401)), false)
  assert.equal(
    await isOutdated(page, (async () => {
      throw new TypeError('Failed to fetch')
    }) as unknown as typeof fetch),
    false,
  )
})
