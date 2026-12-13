import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { classifyPullError } from './image'
import { layerSizes, parseRef, pullClock, pullText, pullThroughApi, PullTracker, type PullProgress } from './pull'

const A = 'aaaaaaaaaaaa'
const B = 'bbbbbbbbbbbb'

test('the tracker adds up layers against the manifest and knows when only unpacking is left', () => {
  const t = new PullTracker()
  t.setSizes(
    new Map([
      [A, 1_000],
      [B, 3_000],
    ]),
  )
  t.feed({ id: 'latest', status: 'Pulling from x' })
  t.feed({ id: 'cccccccccccc', status: 'Download complete' }) // the config blob: not a layer
  t.feed({ id: A, status: 'Pulling fs layer' })
  t.feed({ id: A, status: 'Downloading', progressDetail: { current: 400, total: 1_000 } })
  assert.deepEqual(t.progress(), { doneBytes: 400, totalBytes: 4_000, unpacking: false })
  t.feed({ id: A, status: 'Download complete' })
  assert.equal(t.progress().unpacking, false, 'the other layer has not started')
  t.feed({ id: B, status: 'Already exists' })
  assert.deepEqual(t.progress(), { doneBytes: 4_000, totalBytes: 4_000, unpacking: true })
})

test('without the manifest there is no total', () => {
  const t = new PullTracker()
  t.feed({ id: A, status: 'Downloading', progressDetail: { current: 1.2e9, total: 2e9 } })
  assert.equal(pullText(t.progress()), '1.2 GB so far')
  assert.equal(pullText({ doneBytes: 1.1e9, totalBytes: 2.4e9, unpacking: false }), '1.1 of 2.4 GB')
})

test('parseRef wants a registry, a name and a tag', () => {
  assert.deepEqual(parseRef('ghcr.io/someone/igor-computer:abc123'), { registry: 'ghcr.io', name: 'someone/igor-computer', tag: 'abc123' })
  assert.equal(parseRef('python:3.12'), null)
})

test('layerSizes signs in anonymously and picks this architecture', async () => {
  const seen: string[] = []
  const fetcher = (async (url: string, init?: RequestInit) => {
    seen.push(String(url))
    if (url.startsWith('https://reg.example/token')) return Response.json({ token: 'anon' })
    if (!(init!.headers as Record<string, string>).authorization)
      return new Response('', { status: 401, headers: { 'www-authenticate': 'Bearer realm="https://reg.example/token",service="reg.example",scope="repository:me/img:pull"' } })
    if (url.endsWith('/manifests/v1'))
      return Response.json({
        manifests: [
          { digest: 'sha256:x', platform: { os: 'linux', architecture: 'amd64' } },
          { digest: 'sha256:y', platform: { os: 'linux', architecture: 'arm64' } },
        ],
      })
    return Response.json({
      layers: [
        { digest: `sha256:${A}ffff`, size: 5 },
        { digest: `sha256:${B}ffff`, size: 7 },
      ],
    })
  }) as unknown as typeof fetch
  const sizes = await layerSizes('reg.example/me/img:v1', { arch: 'arm64', fetcher })
  assert.deepEqual(
    [...sizes],
    [
      [A, 5],
      [B, 7],
    ],
  )
  assert.ok(seen.at(-1)!.endsWith('/manifests/sha256:y'))
})

test('pullThroughApi streams progress; failures read like the CLI’s', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'igor-pull-'))
  const sock = path.join(dir, 'd.sock')
  const daemon = http.createServer((req, res) => {
    const tag = new URL(req.url!, 'http://x').searchParams.get('tag')
    if (tag === 'gone') return res.writeHead(404).end(JSON.stringify({ message: 'reg.example/me/img:gone: not found' }))
    res.write(`${JSON.stringify({ id: A, status: 'Downloading', progressDetail: { current: 1, total: 2 } })}\n{"id":"${A}","sta`)
    res.write('tus":"Pull complete"}\n')
    res.end(tag === 'cut' ? JSON.stringify({ error: 'unexpected EOF' }) : '')
  })
  await new Promise<void>((r) => daemon.listen(sock, r))
  const sizes = async () => new Map([[A, 2]])
  const seen: PullProgress[] = []
  const ok = await pullThroughApi(sock, 'reg.example/me/img:v1', { timeoutMs: 5_000, sizes, onProgress: (p) => seen.push(p) })
  assert.equal(ok.code, 0)
  assert.equal(seen.at(-1)!.unpacking, true)
  const gone = await pullThroughApi(sock, 'reg.example/me/img:gone', { timeoutMs: 5_000, sizes })
  assert.equal(gone.code, 1)
  assert.equal(classifyPullError(gone), 'missing')
  assert.equal(classifyPullError(await pullThroughApi(sock, 'reg.example/me/img:cut', { timeoutMs: 5_000, sizes })), 'network')
  assert.equal((await pullThroughApi(path.join(dir, 'none.sock'), 'reg.example/me/img:v1', { timeoutMs: 5_000, sizes })).code, 1)
  daemon.closeAllConnections()
  await new Promise((r) => daemon.close(r))
  fs.rmSync(dir, { recursive: true })
})

test('the time left is the average of the last 20 seconds: it goes down evenly while a throttled download comes in bursts', () => {
  const left = pullClock()
  const totalBytes = 2.4e9
  const at = (doneBytes: number, s: number, unpacking = false) => left({ doneBytes, totalBytes, unpacking }, s * 1_000)
  // a retry: half of it is here from the first moment, and says nothing about the speed
  let done = 1.2e9
  assert.equal(at(0, 0), null)
  const said: number[] = []
  // 5 MB/s, all of it in one second of every four
  for (let s = 1; s <= 120; s++) {
    if (s % 4 === 0) done += 20e6
    const n = at(done, s)
    if (s < 6) assert.equal(n, null, 'too early to tell')
    else if (s > 20) said.push(n! - (totalBytes - done) / 5e6)
  }
  assert.ok(Math.max(...said.map(Math.abs)) < 40, `within 40 s of ~220 (${Math.max(...said.map(Math.abs))})`)
  // twice as slow: there within 20 seconds
  for (let s = 121; s <= 145; s++) at((done += 2.5e6), s)
  assert.ok(Math.abs(at((done += 2.5e6), 146)! - (totalBytes - done) / 2.5e6) < 20)
  assert.equal(at(totalBytes, 147, true), null)
  assert.equal(pullClock()({ doneBytes: 1e9, totalBytes: null, unpacking: false }, 0), null)
})
