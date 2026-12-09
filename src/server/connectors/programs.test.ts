import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { getProgram } from './programs'

const bytes = randomBytes(300_000)
const sha = { algorithm: 'sha256' as const, hash: createHash('sha256').update(bytes).digest('hex') }

/** drops the connection half way until it's asked for the rest */
async function serve() {
  const ranges: (string | undefined)[] = []
  const server = http.createServer((req, res) => {
    ranges.push(req.headers.range)
    const from = Number(/bytes=(\d+)-/.exec(req.headers.range ?? '')?.[1] ?? 0)
    if (from >= bytes.length) return void res.writeHead(416).end()
    res.writeHead(from ? 206 : 200, { 'content-length': bytes.length - from })
    if (from) return void res.end(bytes.subarray(from))
    res.write(bytes.subarray(0, 100_000), () => setTimeout(() => res.destroy(), 50))
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/p`, ranges, close: () => new Promise((r) => server.close(r)) }
}

test('a download that was cut off goes on where it stopped, and is checked before it counts', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'igor-programs-'))
  const s = await serve()
  const file = path.join(dir, 'runtime/tool')
  try {
    const parts: (number | null)[] = []
    await getProgram({ name: 'the tool', from: 'Example', url: s.url, sha }, file, { progress: (p) => parts.push(p) })
    assert.ok(fs.readFileSync(file).equals(bytes))
    assert.equal(fs.statSync(file).mode & 0o777, 0o700)
    assert.equal(s.ranges[0], undefined)
    assert.match(s.ranges.at(-1)!, /^bytes=\d+-$/)
    assert.equal(parts.at(-1), 1)

    // not what it should be: the one that's there stays
    await assert.rejects(getProgram({ name: 'the tool', from: 'Example', url: s.url, sha: { ...sha, hash: 'ab'.repeat(32) } }, file), /isn't the tool/)
    assert.ok(fs.readFileSync(file).equals(bytes))
    assert.deepEqual(fs.readdirSync(path.dirname(file)), ['tool'])
    // nobody signed it
    await assert.rejects(getProgram({ name: 'the tool', from: 'Example', url: s.url, sha, signature: '=anchor apple generic' }, file), /isn't the tool/)
  } finally {
    await s.close()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
