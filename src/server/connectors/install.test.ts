import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { download, gitTree } from './install'
import { tmp, touch } from './test-fixtures/runner'

test('a project is downloaded without git, and only the pinned tree is accepted', async (t) => {
  const root = tmp()
  const project = path.join(root, 'project-abc')
  touch(path.join(project, 'a', 'empty.txt'))
  fs.writeFileSync(path.join(project, 'a.txt'), 'hello\n')
  fs.writeFileSync(path.join(project, 'run.sh'), '#!/bin/sh\n', { mode: 0o755 })
  fs.symlinkSync('a.txt', path.join(project, 'link'))
  // what git says: git init; git add -A; git write-tree
  const tree = '62b579e638c146c1e82a08fa6660d0ca9a0e735d'
  assert.equal(gitTree(project), tree)

  execFileSync('/usr/bin/tar', ['-czf', path.join(root, 'p.tgz'), '-C', root, 'project-abc'])
  const asked: string[] = []
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    asked.push(url)
    return new Response(fs.readFileSync(path.join(root, 'p.tgz')))
  })
  const dir = path.join(root, 'out', 'src')
  await download({ repo: 'someone/project', commit: 'abc', tree }, dir)
  assert.deepEqual(asked, ['https://codeload.github.com/someone/project/tar.gz/abc'])
  assert.equal(fs.readFileSync(path.join(dir, 'a.txt'), 'utf8'), 'hello\n')
  await assert.rejects(download({ repo: 'someone/project', commit: 'abc', tree: 'f'.repeat(40) }, dir), /isn’t the expected version/)
  assert.deepEqual(fs.readdirSync(path.dirname(dir)), [], 'nothing of a refused download stays')
})
