import assert from 'node:assert/strict'
import { test } from 'node:test'
import { deserialize, serialize } from './snapshot'

const round = (v: unknown) => deserialize(Buffer.from(serialize(v)))

test('everything an IndexedDB can hold here comes back as it was', () => {
  const store = {
    name: 'igor-x::matrix-sdk-crypto',
    keyPath: null,
    entries: [
      { key: ['a', 1], value: new Uint8Array([0, 255, 7]) },
      { key: new Uint8Array(new ArrayBuffer(16), 4, 8), value: { when: new Date(5), gone: undefined, n: Number.NaN, big: 10n ** 20n } },
      {
        key: 'é日本',
        value: new Map<unknown, unknown>([
          [1, new Set(['x'])],
          ['k', [null, true, 1.5]],
        ]),
      },
      { key: 'buffer', value: new Uint8Array([1, 2]).buffer },
    ],
  }
  const back = round(store) as typeof store
  assert.deepEqual(back, store)
  assert.ok(back.entries[0].value instanceof Uint8Array && back.entries[3].value instanceof ArrayBuffer)
  assert.equal((back.entries[0].value as Uint8Array).buffer.byteLength, 3, 'memory of its own')
})

test('what it would lose or misread is refused', () => {
  assert.throws(() => serialize({ a: new Float32Array(2) }), /can't save/)
  assert.throws(() => serialize({ a: { $: 'bytes' } }), /can't save/)
  assert.throws(() => deserialize(Buffer.from('{"$":"later"}')), /can't read/)
  // node:v8's format, from igor on Node.js
  assert.throws(() => deserialize(Buffer.from([0xff, 0x0f, 0x6f])), /has to be converted first/)
})
