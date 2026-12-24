import { test } from 'node:test'
import assert from 'node:assert/strict'
import manifest from './fixtures/claude-code-manifest.json' with { type: 'json' }
import { createRegistry } from './harness-registry'

test('npm: the version behind a tag, and whether it was withdrawn', async () => {
  const asked: { url: string; accept: string | null }[] = []
  const r = createRegistry(async (url, init) => {
    asked.push({ url, accept: new Headers(init?.headers).get('accept') })
    if (url.endsWith('/0.2.109')) return Response.json({ version: '0.2.109', deprecated: 'use 0.2.113 instead' })
    if (url.endsWith('/9.9.9')) return new Response('{}', { status: 404 })
    return Response.json({ name: '@openai/codex', version: '0.180.0' })
  })
  assert.deepEqual(await r.version('codex', 'latest'), { version: '0.180.0', deprecated: false })
  assert.equal(asked[0].url, 'https://registry.npmjs.org/@openai%2fcodex/latest')
  assert.deepEqual(await r.version('claude', '0.2.109'), { version: '0.2.109', deprecated: true })
  assert.equal(asked[1].url, 'https://registry.npmjs.org/@anthropic-ai%2fclaude-code/0.2.109')
  // unpublished: withdrawn; a tag npm doesn't have can't be told
  assert.deepEqual(await r.version('claude', '9.9.9'), { version: '9.9.9', deprecated: true })
  await assert.rejects(createRegistry(async () => new Response('{}', { status: 404 })).version('claude', 'latest'), /404/)
  await assert.rejects(createRegistry(async () => new Response('busy', { status: 503 })).version('claude', '2.1.357'), /503/)
})

test('Claude Code’s manifest: the SDK versions it was tested with; none when there is no manifest yet', async () => {
  const r = createRegistry(async (url) => {
    if (url === 'https://downloads.claude.ai/claude-code-releases/2.1.357/manifest.json') return Response.json(manifest)
    if (url.includes('/2.1.358/')) return Response.json({ ...manifest, version: '2.1.357' })
    if (url.includes('/2.1.359/')) return new Response('busy', { status: 503 })
    return new Response('<Error>NoSuchKey</Error>', { status: 404 })
  })
  const list = await r.tested('2.1.357')
  assert.equal(list?.length, manifest.sdkCompat.testedWrapperVersions.length)
  assert.ok(list?.includes('0.3.337'))
  assert.equal(await r.tested('2.1.999'), null)
  // not the manifest of that version
  assert.equal(await r.tested('2.1.358'), null)
  await assert.rejects(r.tested('2.1.359'), /503/)
  await assert.rejects(createRegistry(async () => Promise.reject(new TypeError('fetch failed'))).tested('2.1.357'), /fetch failed/)
})
