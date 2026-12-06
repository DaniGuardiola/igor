import assert from 'node:assert/strict'
import fs from 'node:fs'
import net from 'node:net'
import { beforeEach, test } from 'node:test'
import { ensureHome, paths, rereadSettings, settings } from './config'
import { isTaken, moveStreamPort, separatePorts, settlePorts } from './ports'

ensureHome()
const write = (text: string) => {
  fs.writeFileSync(paths.settings, text)
  rereadSettings()
}
const taken =
  (...ports: number[]) =>
  async (p: number) =>
    ports.includes(p)
const ports = () => [settings().port, settings().computer.viewPort]
const all = () => [...ports(), settings().computer.streamPort]
beforeEach(() => write('{}'))

test('its own ports, when nobody else has them', async () => {
  assert.equal(await settlePorts(taken()), true)
  assert.deepEqual(ports(), [7420, 7430])
  assert.equal(fs.readFileSync(paths.settings, 'utf8'), '{}')
})

test('another program has them: igor takes free ones and remembers', async () => {
  assert.equal(await settlePorts(taken(7420, 7430, 7440)), true)
  assert.deepEqual(ports(), [7442, 7441])
  rereadSettings()
  assert.deepEqual(ports(), [7442, 7441])
})

test('a port somebody chose is not changed (a tunnel may lead there)', async () => {
  write('{"port":8000,"computer":{"viewPort":8001}}')
  assert.equal(await settlePorts(taken(8000, 8001)), false)
  assert.deepEqual(ports(), [8000, 8001])
})

test("the container's own port moves to a free one, and to none of igor's", async () => {
  assert.equal(await moveStreamPort(taken(7440)), true)
  assert.deepEqual(all(), [7420, 7430, 7441])
  write('{"port":7440,"computer":{"viewPort":7441}}')
  await moveStreamPort(taken())
  assert.deepEqual(all(), [7440, 7441, 7442])
})

test('ports that were given twice are separated, also ones somebody wrote down', async () => {
  write('{"computer":{"viewPort":7431}}')
  await separatePorts(taken())
  assert.deepEqual(all(), [7420, 7431, 7440])
  write('{"port":7430}')
  await separatePorts(taken())
  assert.deepEqual(all(), [7430, 7440, 7431])
  write('{"port":7431}')
  assert.equal(await settlePorts(taken()), true)
  assert.deepEqual(all(), [7431, 7430, 7440])
})

test('taken on either address of localhost', async () => {
  for (const host of ['127.0.0.1', '::1']) {
    const s = net.createServer().listen(0, host)
    await new Promise((r) => s.once('listening', r))
    const { port } = s.address() as net.AddressInfo
    assert.equal(await isTaken(port), true, host)
    await new Promise((r) => s.close(r))
    assert.equal(await isTaken(port), false, host)
  }
})
