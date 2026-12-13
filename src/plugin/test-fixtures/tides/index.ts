// A plugin with everything one can have.
import { definePlugin, SignedOut, tool, z } from 'igor/plugin'
import fs from 'node:fs'
import path from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { high } from './water'

console.log('this would break the protocol on stdout')

export default definePlugin({
  async connect({ ask, working, until, dir }) {
    let { place } = await ask({ title: 'Where?', fields: [{ key: 'place', label: 'Place', kind: 'text' }] })
    if (place === 'nowhere') place = (await ask({ title: 'Where?', fields: [{ key: 'place', label: 'Place', kind: 'text' }], error: "There's no sea there." })).place
    const { chart, chartName } = await ask({ title: 'Its chart', fields: [{ key: 'chart', label: 'Chart', kind: 'file' }] })
    const { choice } = await ask({ title: 'Which harbour?', choices: chart!.split('\n').map((id) => ({ id, label: `${id} harbour` })) })
    working(`Looking for ${choice} in ${chartName}`, 0.5)
    let looked = 0
    await until({ title: 'Say yes there', action: { label: 'Open Tides', url: 'https://example.com' } }, () => ++looked > 1)
    fs.writeFileSync(path.join(dir, 'place'), place!)
    return { account: place, extra: choice, values: { place: place! } }
  },
  async check({ values, owner, dir }) {
    if (!values.place) throw new SignedOut('Signed out of Tides.')
    return { account: `${fs.readFileSync(path.join(dir, 'place'), 'utf8')} for ${owner.name}` }
  },
  async disconnect({ dir }) {
    fs.rmSync(path.join(dir, 'place'))
  },
  tools: {
    high_tide: tool({
      about: 'When the water is high.',
      input: { days: z.number().int().default(1), unit: z.enum(['m', 'ft']).optional() },
      run: async ({ days, unit }, { values }) => ({ place: values.place, days, unit, at: high }),
    }),
    picture: tool({ about: 'The sea.', input: {}, run: async () => ({ image: 'aGk=', type: 'image/png' }) }),
    nothing: tool({ about: 'Does it.', input: {}, run: async () => undefined }),
    broken: tool({
      about: 'Fails.',
      input: {},
      run: async () => {
        throw new Error('Tides answered 500.')
      },
    }),
    signed_out: tool({
      about: 'Was signed out.',
      input: {},
      run: async () => {
        throw new SignedOut()
      },
    }),
    wait: tool({
      about: 'Waits, and says so in a file when it was stopped.',
      input: {},
      run: async (_, { dir, signal }) => {
        signal.addEventListener('abort', () => fs.writeFileSync(path.join(dir, 'stopped'), ''))
        await sleep(60_000, undefined, { signal })
      },
    }),
    hang: tool({
      about: 'Never ends.',
      input: {},
      run: async () => {
        for (;;);
      },
    }),
    exit: tool({ about: 'Ends the process.', input: {}, run: async () => process.exit() }),
  },
  watch: async (since: number | null) => ({ since: (since ?? 0) + 1, events: since ? [{ summary: 'High water', data: { since } }] : [] }),
})
