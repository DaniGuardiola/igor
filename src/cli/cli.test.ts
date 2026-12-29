// The igor command as people run it, as its own process: against igor's real core with a fake brain, and
// against the web app's mock server for what needs an answer.
import { makeServices, newAgent, testHome, waitFor } from '../server/threads/testkit'
import { echoScript, type FakeStep, type FakeTurn } from '../server/threads/fake-brain'
import assert from 'node:assert/strict'
import { spawn, type ChildProcess } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import http, { type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { after, before, test } from 'node:test'
import { localKey } from '../server/http/auth'
import { startHttp } from '../server/http/server'
import { announce } from '../service/local'

const KEY = localKey()
const user = fs.mkdtempSync(path.join(os.tmpdir(), 'igor-user-'))
let k: ReturnType<typeof makeServices>
let server: Server

before(async () => {
  // "slowly" is told in two messages, with a while between them
  const script = (t: FakeTurn): FakeStep[] => {
    const slow = /\bslowly (\d+)$/.exec(t.input.text)
    return slow ? [{ say: 'One.' }, { wait: Number(slow[1]) }, { say: 'Two.' }] : echoScript(t)
  }
  k = makeServices({ brain: { chunkDelayMs: 60, script } })
  await newAgent(k.s, 'Ana')
  await newAgent(k.s, 'Bo')
  server = await startHttp(k.s, 0)
  announce((server.address() as AddressInfo).port)
})
after(async () => {
  await k.dispose()
  server.closeAllConnections()
  server.close()
})

interface Run {
  code: number | null
  out: string
  err: string
  /** each piece of stdout, and when it came */
  pieces: { text: string; at: number }[]
}

function start(args: string[], o: { home?: string; input?: string; env?: Record<string, string>; onOut?: (all: string, child: ChildProcess) => void } = {}): Promise<Run> {
  // nothing of this process's environment: the command has to work from anywhere
  const child = spawn(process.execPath, [path.join(import.meta.dirname, 'main.ts'), ...args], {
    env: { HOME: user, IGOR_HOME: o.home ?? testHome, ...o.env },
    cwd: path.resolve(import.meta.dirname, '../..'),
    stdio: [o.input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'],
  })
  child.stdin?.end(o.input)
  const r: Run = { code: null, out: '', err: '', pieces: [] }
  child.stdout!.on('data', (d) => {
    r.out += d
    r.pieces.push({ text: String(d), at: Date.now() })
    o.onOut?.(r.out, child)
  })
  child.stderr!.on('data', (d) => (r.err += d))
  return new Promise((resolve) =>
    child.on('close', (code) => {
      assert.ok(!`${r.out}${r.err}`.includes(KEY), 'the key is never printed')
      resolve({ ...r, code })
    }),
  )
}
const events = (out: string) =>
  out
    .trim()
    .split('\n')
    .map((l) => JSON.parse(l))

test('ask prints each thing as it is told', async () => {
  const r = await start(['ask', 'slowly 200'])
  assert.deepEqual([r.code, r.out, r.err], [0, 'One.\n\nTwo.\n', ''])
  assert.equal(r.pieces[0].text, 'One.')
  assert.ok(r.pieces.length > 1 && r.pieces.at(-1)!.at - r.pieces[0].at > 50, 'in pieces, not at the end')
})

test('which assistant, and what: by name when the first word is one', async () => {
  const last = (slug: string) => {
    const agent = k.s.agents.list().find((a) => a.slug === slug)!
    return k.s.threads
      .messages(agent.mainThreadId, { limit: 10 })
      .messages.filter((m) => m.role === 'user')
      .at(-1)?.parts
  }
  assert.equal((await start(['ask', 'bo', 'hello', 'you'])).code, 0)
  assert.deepEqual(last('bo'), [{ type: 'text', text: 'hello you' }])
  assert.equal((await start(['ask', 'What', 'now?'])).code, 0)
  assert.deepEqual(last('ana'), [{ type: 'text', text: 'What now?' }])
  // a question and what it is about
  assert.equal((await start(['ask', 'Bo', 'explain this'], { input: 'line 1\nline 2\n' })).code, 0)
  assert.deepEqual(last('bo'), [{ type: 'text', text: 'explain this\n\nline 1\nline 2' }])
  assert.equal((await start(['ask'], { input: 'only a pipe' })).code, 0)
  assert.deepEqual(last('ana'), [{ type: 'text', text: 'only a pipe' }])
})

test('ask without a question is used wrongly', async () => {
  const r = await start(['ask', 'Ana'], { input: '' })
  assert.deepEqual([r.code, r.out], [2, ''])
  assert.match(r.err, /Ask what\?/)
})

test('ask --json: one event per line, the whole answer in the last', async () => {
  const r = await start(['ask', '--json', 'use get_time'])
  const all = events(r.out)
  assert.deepEqual(
    all.filter((e) => e.type === 'tool').map((e) => [e.label, e.status]),
    [
      ['Get time', 'done'],
      ['Sent you a message', 'done'],
    ],
  )
  assert.equal(all.at(-1).type, 'end')
  assert.equal(all.at(-1).status, 'done')
  assert.equal(all.at(-1).assistant.name, 'Ana')
  assert.equal(
    all
      .filter((e) => e.type === 'text')
      .map((e) => e.text)
      .join(''),
    all.at(-1).text,
  )
})

test('Ctrl+C stops the assistant, too', async () => {
  let pressed = false
  const onOut = (_: string, child: ChildProcess) => void (pressed ||= child.kill('SIGINT'))
  const r = await start(['ask', 'Ana', 'slowly 20000'], { onOut })
  assert.equal(r.code, 130)
  assert.equal(r.out.trim(), 'One.')
  await waitFor(() => !k.s.conversation.anyRunning(), 2_000, 'the assistant to stop')
})

test('a brain that fails is a failure with its reason', async () => {
  k.brain.o.failOpen = 'Claude is signed out.'
  // a new one: the others have their session open
  await newAgent(k.s, 'Cy')
  const r = await start(['ask', 'cy', 'hi'])
  k.brain.o.failOpen = undefined
  await k.s.agents.remove(k.s.agents.list().find((a) => a.slug === 'cy')!.id)
  assert.equal(r.code, 1)
  assert.match(r.err, /signed out/)
})

test('assistants, computer and status, for people and for scripts', async () => {
  assert.match((await start(['assistants'])).out, /^Ana.*\nBo/)
  assert.deepEqual(
    JSON.parse((await start(['assistants', '--json'])).out).map((a: any) => [a.name, a.slug, a.working]),
    [
      ['Ana', 'ana', false],
      ['Bo', 'bo', false],
    ],
  )
  assert.equal((await start(['computer'])).code, 0)
  assert.equal(JSON.parse((await start(['computer', '--json'])).out).state, 'unavailable')
  const status = await start(['status'])
  assert.equal(status.code, 0)
  assert.match(status.out, /^igor is running in a terminal: http:\/\/localhost:\d+\n {2}Assistants Ana, Bo\n/)
  const { state, service } = JSON.parse((await start(['status', '--json'])).out)
  assert.deepEqual([state, service.pid], ['running', process.pid])
})

test('over SSH there is no browser to open, so it gives a link for the one at the other end', async () => {
  const r = await start(['open'], { env: { SSH_CONNECTION: '1 2 3 4' } })
  assert.equal(r.code, 0)
  const { service } = JSON.parse((await start(['status', '--json'])).out)
  const port = new URL(service.address).port
  assert.match(r.out, /only opens on .* itself/)
  assert.ok(r.out.includes(`-L ${port}:localhost:${port}`), r.out)
  const link = /http:\/\/localhost:\d+\/\?code=\S+/.exec(r.out)![0]
  const first = await fetch(link, { redirect: 'manual' })
  assert.match(first.headers.get('set-cookie') ?? '', /^igor_key=/)
  assert.equal((await fetch(link, { redirect: 'manual' })).headers.get('set-cookie'), null, 'it works once')
})

test("igor isn't running: said plainly, with the code scripts can tell it by", async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'igor-none-'))
  for (const args of [['ask', 'hi'], ['assistants'], ['computer'], ['status']]) {
    const r = await start(args, { home })
    assert.equal(r.code, 3, args[0])
    assert.match(r.out + r.err, /igor isn’t running\. Start it with "bun igor start"\./)
  }
  const plain = await start([], { home })
  assert.equal(plain.code, 0)
  assert.match(plain.out, /isn’t running[^]*Usage: bun igor/)
  assert.equal(JSON.parse((await start(['status', '--json'], { home })).out).state, 'stopped')
  assert.deepEqual(fs.readdirSync(home), [], 'asking leaves nothing behind')
})

test('what it does not know', async () => {
  for (const [args, why] of [
    [['frobnicate'], /isn’t a command/],
    [['status', '--wat'], /Unknown option '--wat'/],
    [['stop', 'it'], /doesn’t take "it"/],
    [['computer', 'explode'], /"status" and "shell"/],
    [['logs', '-n', 'x'], /number of lines/],
    [['computer', 'shell'], /needs a terminal/],
  ] as const) {
    const r = await start([...args])
    assert.equal(r.code, 2, args.join(' '))
    assert.match(r.err, why)
    assert.equal(r.out, '')
  }
  assert.match((await start(['ask', '--help'])).out, /Usage/)
  assert.match((await start(['--version'])).out, /^igor \d+\.\d+\.\d+ from source\n$/)
})

test('logs, and whoever reads may have enough', async () => {
  const log = path.join(testHome, 'logs/igor.log')
  fs.mkdirSync(path.dirname(log), { recursive: true })
  fs.writeFileSync(log, 'one\ntwo\nthree\n')
  assert.equal((await start(['logs', '-n', '2'])).out, 'two\nthree\n')
  const followed = await start(['logs', '-f', '-n', '1'], {
    onOut(all, child) {
      if (all === 'three\n') fs.appendFileSync(log, 'four\n')
      // emptied, like igor does when it gets too big
      else if (all === 'three\nfour\n') fs.writeFileSync(log, 'new\n')
      else child.kill()
    },
  })
  assert.equal(followed.out, 'three\nfour\nnew\n')
})

test('uninstall says what goes, and does nothing without a yes', async () => {
  const r = await start(['uninstall'])
  assert.equal(r.code, 2)
  assert.match(r.out, /its assistants stop[^]*stay in .*With --data they go, too\.\nThe folder igor runs from stays/)
  assert.match(r.err, /Nothing was removed/)
  assert.match((await start(['uninstall', '--data'])).out, /to the Trash: your assistants, all conversations/)
  assert.ok(fs.existsSync(path.join(testHome, 'igor.db')))
})

test('a backup, and back to it in another home', async () => {
  const disk = fs.mkdtempSync(path.join(os.tmpdir(), 'igor-disk-'))
  const off = await start(['backup'])
  assert.deepEqual([off.code, off.out], [2, ''])
  assert.match(off.err, /no folder for backups yet\. Choose one: bun igor backup --to <folder>/)
  const gone = await start(['backup', '--to', path.join(disk, 'gone')])
  assert.equal(gone.code, 1)
  assert.match(gone.err, /^Can’t reach .*gone\.\n$/)
  const first = await start(['backup', '--to', disk])
  const key = /^Recovery key: (\S+)\n/.exec(first.out)![1]
  assert.match(first.out, /Backed up to .*igor backups \([\d.]+ MB\)\.\n$/)
  const again = await start(['backup'])
  assert.equal(again.code, 0)
  assert.ok(!again.out.includes('Recovery key'))

  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'igor-new-'))
  const none = await start(['restore', os.tmpdir(), '--yes'], { home, input: key })
  assert.match(none.err, /There is no backup in/)
  const wrong = await start(['restore', disk, '--yes'], { home, input: 'AAAA' })
  assert.deepEqual([wrong.code, wrong.err], [1, 'That recovery key doesn’t open this backup.\n'])
  const unsure = await start(['restore', disk], { home, input: key })
  assert.match(unsure.err, /Nothing was restored\. Add --yes/)
  assert.ok(!fs.existsSync(path.join(home, 'igor.db')))
  const r = await start(['restore', disk, '--yes'], { home, input: key.toLowerCase() })
  assert.deepEqual([r.code, r.err], [0, ''])
  assert.match(r.out, /^\S.*igor-[\d-]+-[0-9a-f]{6}\.tar\.gz\.age\n.*\d{4}.*MB\nIt’s back\. Start igor with "bun igor start"\.\n$/)
  assert.ok(fs.existsSync(path.join(home, 'igor.db')))
})

test('an assistant that asks first: waits for the answer, wherever it is given', async (t) => {
  const port = 20_000 + (process.pid % 20_000)
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'igor-mock-'))
  const mock = spawn(process.execPath, [path.resolve(import.meta.dirname, '../web/dev/mock-server.ts')], { env: { ...process.env, PORT: String(port), MOCK_SPEED: '0.02' }, stdio: 'ignore' })
  t.after(() => mock.kill())
  const api = `http://127.0.0.1:${port}`
  while (!(await fetch(`${api}/api/agents`).catch(() => null))) await new Promise((r) => setTimeout(r, 50))
  fs.mkdirSync(path.join(home, 'secrets'))
  fs.writeFileSync(path.join(home, 'secrets/local-key'), 'x')
  fs.writeFileSync(path.join(home, 'server.json'), JSON.stringify({ pid: mock.pid, address: api, api, problem: null }))
  const answer = (approved: boolean) => {
    let sent = false
    return (all: string) => {
      const asked = events(all.slice(0, all.lastIndexOf('\n') + 1) || '{}').find((e) => e.type === 'approval')
      if (!asked || sent) return
      sent = true
      void fetch(`${api}/api/approvals/${asked.id}`, { method: 'POST', body: JSON.stringify({ approved }) })
    }
  }
  for (const yes of [true, false]) {
    const r = await start(['ask', '--json', 'send the email'], { home, onOut: answer(yes) })
    const all = events(r.out)
    assert.deepEqual(
      all.filter((e) => e.type === 'approval').map((e) => e.status),
      ['pending', yes ? 'approved' : 'denied'],
    )
    assert.match(all.at(-1).text, yes ? /^Sent\./ : /I didn’t send it/)
    assert.equal(r.code, 0)
  }
})

test('a name with a mistake in it sends the question to nobody', async () => {
  for (const words of [
    ['Anna', 'a private question'],
    ['Zoe', 'a private question'],
    ['Anna', 'a', 'private', 'question'],
  ]) {
    const r = await start(['ask', ...words])
    assert.equal(r.code, 2)
    assert.match(r.err, new RegExp(`no assistant called ${words[0]}\\. You have: Ana, Bo\\.`))
  }
  for (const a of k.s.agents.list()) assert.ok(!JSON.stringify(k.s.threads.messages(a.mainThreadId, {})).includes('a private question'))
})

test("a proxy in the terminal never gets igor's key", async () => {
  const seen: string[] = []
  const proxy = http.createServer((req, res) => {
    seen.push(`${req.url} ${JSON.stringify(req.headers)}`)
    res.writeHead(502).end()
  })
  await new Promise<void>((r) => proxy.listen(0, '127.0.0.1', r))
  const url = `http://127.0.0.1:${(proxy.address() as AddressInfo).port}`
  for (const name of ['http_proxy', 'HTTP_PROXY', 'all_proxy']) {
    const r = await start(['assistants'], { env: { [name]: url, NO_PROXY: 'example.com' } })
    assert.deepEqual([r.code, /Ana/.test(r.out)], [0, true], name)
  }
  assert.deepEqual(seen, [])
  await new Promise((r) => proxy.close(r))
})
