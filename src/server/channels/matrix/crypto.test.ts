// Offline tests of the E2EE pieces: real Rust crypto on the persisted store, the session safety
// checks (with a fake homeserver), and attachment encryption.
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readdir, rename, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const home = await mkdtemp(join(tmpdir(), 'igor-home-'))
process.env.IGOR_HOME = home
await import('../../config').then((c) => c.ensureHome())
const { createClient } = await import('matrix-js-sdk')
const { openCryptoStore, storedCryptoPrefix } = await import('./crypto-store')
const { openMatrixSession, cryptoFile, ChannelError } = await import('./client')
const { encryptAttachment, decryptAttachment, mediaUrl, readLimited, TooLargeError } = await import('./media')

test.after(() => rm(home, { recursive: true, force: true }))

test('real Rust crypto device identity survives closing and restoring disk storage', async () => {
  const root = await mkdtemp(join(tmpdir(), 'igor-crypto-'))
  const path = join(root, 'device.crypto')
  const prefix = `igor-${'a'.repeat(64)}-`
  const create = () =>
    createClient({
      baseUrl: 'https://example.org',
      userId: '@bot:example.org',
      deviceId: 'DEVICE',
      accessToken: 'fake',
      fetchFn: async () => {
        throw new Error('Unexpected network request')
      },
    })
  try {
    const store = await openCryptoStore(path, prefix)
    await assert.rejects(openCryptoStore(path, prefix), /already open/)
    const first = create()
    await first.initRustCrypto({ cryptoDatabasePrefix: prefix })
    const before = await first.getCrypto()!.getOwnDeviceKeys()
    first.stopClient()
    await store.close()
    assert.equal((await stat(path)).mode & 0o777, 0o600)
    await assert.rejects(stat(path + '.lock')) // lock released
    const moved = join(root, 'relocated.crypto')
    await rename(path, moved)
    const restoredPrefix = await storedCryptoPrefix(moved, `igor-${'b'.repeat(64)}-`)
    assert.equal(restoredPrefix, prefix)
    const restored = await openCryptoStore(moved, restoredPrefix)
    const second = create()
    await second.initRustCrypto({ cryptoDatabasePrefix: prefix })
    assert.deepEqual(await second.getCrypto()!.getOwnDeviceKeys(), before)
    second.stopClient()
    await restored.close()
    await writeFile(path, 'corrupt')
    await assert.rejects(openCryptoStore(path, prefix))
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('a stale lock from a dead process is taken over', async () => {
  const root = await mkdtemp(join(tmpdir(), 'igor-crypto-'))
  try {
    const path = join(root, 'x.crypto')
    await writeFile(path + '.lock', '999999')
    const store = await openCryptoStore(path, `igor-${'c'.repeat(64)}-`)
    await store.close()
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('crypto file name is sha256 of [server, user, device]', () => {
  const { hash, file } = cryptoFile('/d', 'https://matrix.org', '@a:matrix.org', 'DEV')
  assert.match(hash, /^[a-f0-9]{64}$/)
  assert.equal(file, `/d/crypto/${hash}.crypto`)
})

function fakeServer(keys: Record<string, unknown>) {
  const original = globalThis.fetch
  const requests: string[] = []
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = String(input instanceof Request ? input.url : input)
    requests.push(url)
    if (url.endsWith('whoami')) return Response.json({ user_id: '@bot:example.org', device_id: 'FOREIGN' })
    if (url.endsWith('keys/query')) return Response.json({ device_keys: { '@bot:example.org': { FOREIGN: { keys } } } })
    throw new Error('Unexpected network request ' + url)
  }) as typeof fetch
  return { requests, restore: () => (globalThis.fetch = original) }
}

test('server has keys for this device but no local store: refuse before creating or uploading keys', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'igor-guard-'))
  const srv = fakeServer({ 'ed25519:FOREIGN': 'existing-public-key' })
  try {
    await assert.rejects(openMatrixSession({ dataDir, server: 'https://example.org', token: 'fake' }), (e: any) => {
      assert.ok(e instanceof ChannelError)
      assert.equal(e.kind, 'signed_out')
      assert.match(e.why ?? '', /has encryption keys/)
      return true
    })
    assert.equal(srv.requests.length, 2)
    assert.deepEqual(await readdir(dataDir), [])
  } finally {
    srv.restore()
    await rm(dataDir, { recursive: true, force: true })
  }
})

test('a rejected token needs a new sign-in, a busy server just time', async () => {
  const original = globalThis.fetch
  globalThis.fetch = (async () => Response.json({ errcode: 'M_UNKNOWN_TOKEN' }, { status: 401 })) as typeof fetch
  try {
    await assert.rejects(openMatrixSession({ dataDir: '/nonexistent', server: 'https://example.org', token: 'x' }), (e: any) => {
      assert.equal(e.kind, 'signed_out')
      assert.doesNotMatch(e.message, /M_UNKNOWN_TOKEN/)
      assert.match(e.why, /M_UNKNOWN_TOKEN/)
      return true
    })
    globalThis.fetch = (async () => new Response('busy', { status: 503 })) as typeof fetch
    await assert.rejects(openMatrixSession({ dataDir: '/nonexistent', server: 'https://example.org', token: 'x' }), (e: any) => e.kind === 'transient')
  } finally {
    globalThis.fetch = original
  }
})

test('SDK chatter stays out of the logs; warnings still reach them', async () => {
  const { logger } = await import('matrix-js-sdk/lib/logger.js')
  const original = { info: console.info, debug: console.debug, log: console.log }
  const seen: string[] = []
  console.info = console.debug = (...a: unknown[]) => seen.push(`quiet ${a.join(' ')}`)
  console.log = (...a: unknown[]) => seen.push(String(a[0]))
  try {
    const child = logger.getChild('[MatrixRTCSession !room]')
    logger.info("Stopping queue 'message' as it is now empty")
    child.debug('No membership changes detected')
    child.warn('Sync failed badly')
    logger.warn('Missing default global override push rule .m.rule.foo')
    assert.equal(seen.length, 1)
    assert.match(seen[0], /WARN .*\[matrix-sdk\].*Sync failed badly/)
  } finally {
    Object.assign(console, original)
  }
})

test('attachments: encrypt → decrypt round trip, tamper detection, media URL, size cap', async () => {
  const data = Buffer.from('hello world, this is a voice note')
  const enc = encryptAttachment(data)
  assert.notDeepEqual(enc.ciphertext, data)
  const file = { ...enc.file, url: 'mxc://example.org/abc' }
  assert.deepEqual(decryptAttachment(enc.ciphertext, file), data)
  const tampered = Buffer.from(enc.ciphertext)
  tampered[0] ^= 1
  assert.throws(() => decryptAttachment(tampered, file), /integrity/)
  assert.equal(mediaUrl('https://matrix.org', 'mxc://matrix.org/AbC').href, 'https://matrix.org/_matrix/client/v1/media/download/matrix.org/AbC')
  assert.throws(() => mediaUrl('https://matrix.org', 'https://evil/x'))
  const big = new Response(Buffer.alloc(2048)).body
  await assert.rejects(readLimited(big, 1024), TooLargeError)
  assert.equal((await readLimited(new Response(Buffer.alloc(10)).body, 1024)).length, 10)
})
