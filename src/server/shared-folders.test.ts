import { makeServices } from './threads/testkit'
import { mock, test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { avatarFile } from './agents/agents'
import { paths } from './config'
import { downloadDir } from './connectors/common'
import { getFile, saveFile } from './files'
import { ownerAbout, patchOwnerProfile } from './owner'
import { igorTools } from './tools/igor-tools'

const SECRET = 'a made-up secret'
const PNG = Buffer.from('89504e470d0a1a0a', 'hex')

/** what the computer can do in the folders it shares: put a link where a file of igor's was */
function link(file: string, to: string) {
  fs.rmSync(file, { recursive: true, force: true })
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.symlinkSync(to, file)
}

test('a link in a shared folder never leads igor to the rest of its home', async () => {
  const k = makeServices()
  const { agents } = k.s
  const secret = path.join(paths.secrets, 'made-up.md')
  fs.mkdirSync(paths.secrets, { recursive: true })
  fs.writeFileSync(secret, SECRET)
  fs.writeFileSync(path.join(paths.secrets, 'u-1.png'), PNG)
  const before = fs.readdirSync(paths.secrets).sort()
  try {
    patchOwnerProfile({ name: 'Sam', about: 'Likes tea.' })
    const ada = await agents.create({ name: 'Ada', description: '', instructions: 'Be brief.', brain: 'claude' })
    const dir = agents.dir(ada)
    const prompt = () => agents.buildSystemPrompt(ada, { threadKind: 'main' })
    assert.match(prompt(), /Be brief\.[\s\S]*Likes tea\./)

    link(path.join(dir, 'AGENTS.md'), secret)
    link(path.join(paths.shared, 'USER.md'), secret)
    link(path.join(paths.shared, 'memory', 'one.md'), secret)
    link(path.join(dir, 'memory'), paths.secrets)
    link(path.join(dir, 'avatars'), paths.secrets)
    link(path.join(dir, 'avatar.png'), path.join(paths.secrets, 'u-1.png'))
    const said = mock.method(console, 'log', () => {})
    for (let i = 0; i < 2; i++) assert.doesNotMatch(prompt(), /made-up/)
    said.mock.restore()
    assert.equal(said.mock.calls.filter((c) => /WARN .*agents\/ada\/AGENTS\.md leads out of /.test(String(c.arguments[0]))).length, 1, 'the log says why, once')
    assert.equal(agents.readInstructions(ada.id), '')
    assert.equal(ownerAbout(), '')
    assert.equal(avatarFile('ada/u-1.png'), null)
    assert.deepEqual(agents.avatars(ada.id), [])
    await assert.rejects(agents.update(ada.id, { avatar: `data:image/png;base64,${PNG.toString('base64')}` }), /somewhere else/)

    const remember = igorTools(k.s, ada).find((t) => t.name === 'remember')!
    for (const scope of ['shared', 'agent']) {
      const said = await remember.run({ file: 'one', scope, content: 'and more' }, { agent: ada } as never).catch((e: Error) => e.message)
      assert.match(JSON.stringify(said), /outside/, scope)
    }

    const sent = saveFile({ name: 'tea.txt', data: Buffer.from('tea') })
    assert.equal(getFile(sent.id)?.name, 'tea.txt')
    link(sent.path, secret)
    assert.equal(getFile(sent.id), null)
    link(path.join(paths.files, 'connectors', 'mail'), paths.secrets)
    assert.throws(() => downloadDir('mail'), /somewhere else/)
    assert.ok(downloadDir('drive').startsWith(paths.files))

    assert.equal(fs.readFileSync(secret, 'utf8'), SECRET)
    assert.deepEqual(fs.readdirSync(paths.secrets).sort(), before)

    // what the owner writes takes the link's place
    await agents.update(ada.id, { instructions: 'Be kind.' })
    patchOwnerProfile({ about: 'Likes coffee.' })
    assert.match(prompt(), /Be kind\.[\s\S]*Likes coffee\./)

    // the folder itself, and where a deleted assistant's goes
    link(dir, paths.secrets)
    await assert.rejects(agents.update(ada.id, { instructions: 'Be bold.' }), /somewhere else/)
    link(path.join(paths.agents, '.deleted'), paths.secrets)
    await agents.remove(ada.id)
    assert.equal(fs.readFileSync(secret, 'utf8'), SECRET)
    assert.deepEqual(fs.readdirSync(paths.secrets).sort(), before)
  } finally {
    await k.dispose()
  }
})
