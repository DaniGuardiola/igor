// The Matrix crypto store as JSON. Not node:v8's serialize(): every runtime has its own format for that (what
// Node wrote can't be read by Bun), and these files have to outlive the runtime, because a bot that can't read
// its keys can't read its messages.

/** What JSON has no form for is written as { $: what it is, v: value }. */
type Tagged = { $: string; v?: unknown }

/** Throws for a type it doesn't know: a save that fails is better than one that forgets something. */
function pack(v: unknown): unknown {
  if (v === null || typeof v === 'string' || typeof v === 'boolean') return v
  if (typeof v === 'number') return Number.isFinite(v) ? v : { $: 'number', v: String(v) }
  if (typeof v === 'bigint') return { $: 'bigint', v: String(v) }
  if (v === undefined) return { $: 'undefined' }
  if (Array.isArray(v)) return v.map(pack)
  if (v instanceof Uint8Array) return { $: 'bytes', v: Buffer.from(v.buffer, v.byteOffset, v.byteLength).toString('base64') }
  if (v instanceof ArrayBuffer) return { $: 'buffer', v: Buffer.from(v).toString('base64') }
  if (v instanceof Date) return { $: 'date', v: v.getTime() }
  if (v instanceof Map) return { $: 'map', v: [...v].map(pack) }
  if (v instanceof Set) return { $: 'set', v: [...v].map(pack) }
  const entries = Object.entries(v as object)
  if (Object.prototype.toString.call(v) !== '[object Object]' || entries.some(([k]) => k === '$'))
    throw new Error(`The Matrix crypto store has something in it that igor can't save (${Object.prototype.toString.call(v)}).`)
  return Object.fromEntries(entries.map(([k, x]) => [k, pack(x)]))
}

function unpack(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(unpack)
  if (v === null || typeof v !== 'object') return v
  if (!('$' in v)) return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, unpack(x)]))
  const t = v as Tagged
  // a copy: small Buffers share their memory with others
  const bytes = () => new Uint8Array(Buffer.from(t.v as string, 'base64'))
  if (t.$ === 'bytes') return bytes()
  if (t.$ === 'buffer') return bytes().buffer
  if (t.$ === 'number') return Number(t.v)
  if (t.$ === 'bigint') return BigInt(t.v as string)
  if (t.$ === 'undefined') return undefined
  if (t.$ === 'date') return new Date(t.v as number)
  if (t.$ === 'map') return new Map(unpack(t.v) as [unknown, unknown][])
  if (t.$ === 'set') return new Set(unpack(t.v) as unknown[])
  throw new Error(`The Matrix crypto store has something in it that igor can't read (${t.$}). Existing keys were preserved.`)
}

export const serialize = (value: unknown): string => JSON.stringify(pack(value))

export function deserialize(data: Buffer): unknown {
  if (data[0] === 0xff) throw new Error('This Matrix crypto store was saved by igor on Node.js and has to be converted first. Existing keys were preserved.')
  return unpack(JSON.parse(data.toString('utf8')))
}
