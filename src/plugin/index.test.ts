// The way an author writes one. Half of this test is that it compiles.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { definePlugin, SignedOut, tool, z, type Connecting, type Igor } from 'igor/plugin'

const tides = definePlugin({
  async connect({ ask, working, until }) {
    const { place } = await ask({ title: 'Where?', fields: [{ key: 'place', label: 'Place', kind: 'text' }] })
    working(`Looking for ${place}`)
    await until({ title: 'Say yes there', action: { label: 'Open Tides', url: 'https://example.com' } }, () => true)
    return { account: place, values: { place } }
  },
  async check({ values }) {
    if (!values.place) throw new SignedOut()
  },
  tools: {
    high_tide: tool({
      about: 'When the water is high.',
      input: { days: z.number().int().default(1), unit: z.enum(['m', 'ft']).optional() },
      run: async ({ days, unit }, { values }) => `${values.place}: ${days.toFixed()} ${unit?.toUpperCase() ?? 'M'}`,
    }),
  },
  watch: async (since: number | null) => ({ since: (since ?? 0) + 1, events: since ? [{ summary: 'High water', data: { since } }] : [] }),
})

const igor: Igor = { values: {}, owner: { name: 'Sam', timezone: 'Europe/Lisbon' }, dir: '/', signal: new AbortController().signal }

test('a plugin is the plain object its author wrote', async () => {
  const connecting: Connecting = { ...igor, working() {}, ask: async () => ({ place: 'Brest' }), until: async () => {} }
  const { values } = await tides.connect!(connecting)
  assert.equal(await tides.tools!.high_tide.run({ days: 2 }, { ...igor, values: values! }), 'Brest: 2 M')
  await assert.rejects(tides.check!(igor), SignedOut)
  assert.deepEqual(await tides.watch!(null, igor), { since: 1, events: [] })
})
