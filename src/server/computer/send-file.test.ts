import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { paths } from '../config'
import { fileToSend, locate, safeName } from './send-file'

test('locate: igor folders are on the Mac at the same path; /config, /tmp, ~ and relative paths are in the computer', () => {
  assert.deepEqual(locate(path.join(paths.files, 't', 'a.pdf'), 'juni'), { kind: 'files', path: path.join(paths.files, 't', 'a.pdf') })
  assert.deepEqual(locate(path.join(paths.agents, 'juni', 'memory', 'x.md'), 'juni'), { kind: 'mounted', path: path.join(paths.agents, 'juni', 'memory', 'x.md') })
  assert.equal(locate(path.join(paths.shared, 'USER.md'), 'juni').kind, 'mounted')
  assert.deepEqual(locate('/config/workspace/juni/out.csv', 'juni'), { kind: 'computer', path: '/config/workspace/juni/out.csv' })
  assert.deepEqual(locate('~/Downloads/x.pdf', 'juni'), { kind: 'computer', path: '/config/Downloads/x.pdf' })
  assert.deepEqual(locate('report.pdf', 'juni'), { kind: 'computer', path: '/config/workspace/juni/report.pdf' })
  assert.deepEqual(locate('/tmp/s.png', 'juni'), { kind: 'computer', path: '/tmp/s.png' })
  // never anything else of the Mac or the container
  assert.equal(locate('/etc/hosts', 'juni').kind, 'none')
  assert.equal(locate(path.join(paths.secrets, 'x'), 'juni').kind, 'none')
  assert.equal(locate(paths.settings, 'juni').kind, 'none')
  assert.equal(locate('/config/../etc/passwd', 'juni').kind, 'none')
  assert.equal(locate(path.join(paths.agents, '..', 'settings.json'), 'juni').kind, 'none')
  assert.equal(locate('/configx/a', 'juni').kind, 'none')
})

test('fileToSend copies a file of agents/ into files/ (the original stays), refuses links out of the folders', async () => {
  const dir = path.join(paths.agents, 'juni', 'memory')
  fs.mkdirSync(dir, { recursive: true })
  const src = path.join(dir, 'notes.md')
  fs.writeFileSync(src, '# notes')
  const r = await fileToSend(src, { agentSlug: 'juni', threadId: 'thread-1' })
  assert.ok(r && 'path' in r, JSON.stringify(r))
  assert.ok(r.path.startsWith(path.join(paths.files, 'thread-1') + path.sep))
  assert.match(path.basename(r.path), /-notes\.md$/)
  assert.equal(fs.readFileSync(r.path, 'utf8'), '# notes')
  assert.ok(fs.existsSync(src))

  fs.mkdirSync(paths.secrets, { recursive: true })
  fs.writeFileSync(path.join(paths.secrets, 'token'), 'x')
  fs.symlinkSync(path.join(paths.secrets, 'token'), path.join(dir, 'sneaky.md'))
  const bad = await fileToSend(path.join(dir, 'sneaky.md'), { agentSlug: 'juni', threadId: 'thread-1' })
  assert.ok(bad && 'error' in bad && /outside/.test(bad.error))
  assert.deepEqual(await fileToSend(path.join(dir, 'missing.md'), { agentSlug: 'juni', threadId: 't' }), { error: `No file at ${path.join(dir, 'missing.md')}.` })
  // files/ and unknown places are igor's own resolution
  assert.equal(await fileToSend(path.join(paths.files, 'x.pdf'), { agentSlug: 'juni', threadId: 't' }), null)
  assert.equal(await fileToSend('/etc/hosts', { agentSlug: 'juni', threadId: 't' }), null)
})

test('safeName', () => {
  assert.equal(safeName('/config/workspace/my file?.txt'), 'my file_.txt')
  assert.equal(safeName('/'), 'file')
})
