import '../threads/testkit'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { paths } from '../config'
import { serveWeb } from './static'

test('index.html is the only page: the Mac app’s welcome.html is not one of igor’s', async () => {
  const before = paths.repo
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'igor-web-'))
  fs.mkdirSync(path.join(repo, 'dist/web/assets'), { recursive: true })
  for (const f of ['index.html', 'welcome.html', 'assets/a.js']) fs.writeFileSync(path.join(repo, 'dist/web', f), f)
  Object.assign(paths, { repo })
  try {
    const get = async (p: string) => {
      const r = serveWeb(p, 'GET')!
      return [await r.text(), r.headers.get('content-security-policy')]
    }
    for (const p of ['/', '/settings', '/index.html', '/welcome', '/welcome.html', '/Welcome.HTML', '/%77elcome.html'])
      assert.deepEqual(await get(p), ['index.html', "frame-ancestors 'none'; img-src 'self' data: blob:"], p)
    assert.deepEqual(await get('/assets/a.js'), ['assets/a.js', null])
    assert.equal(serveWeb('/assets/b.js', 'GET')!.status, 404)
  } finally {
    Object.assign(paths, { repo: before })
    fs.rmSync(repo, { recursive: true })
  }
})
