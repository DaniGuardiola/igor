import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import plugin from './index'

const signal = new AbortController().signal
const igor = (values: Record<string, string> = {}) => ({ values, owner: { name: 'Sam', timezone: 'Europe/Lisbon' }, dir: '/', signal })
const connect = (city: string) => plugin.connect!({ ...igor({ city }), working() {}, ask: async () => ({}), until: async () => {} })

const PARIS = [
  { name: 'Paris', admin1: 'Île-de-France Region', country: 'France', country_code: 'FR', latitude: 48.85, longitude: 2.35 },
  { name: 'Paris', admin1: 'Texas', country: 'United States', country_code: 'US', latitude: 33.66, longitude: -95.56 },
]
const NOW = {
  current_units: { temperature_2m: '°C', apparent_temperature: '°C', relative_humidity_2m: '%', precipitation: 'mm', wind_speed_10m: 'km/h' },
  current: { time: '2026-12-13T09:00', temperature_2m: 7.5, apparent_temperature: 6, relative_humidity_2m: 98, precipitation: 0, weather_code: 45, wind_speed_10m: 3.7 },
}
const DAYS = {
  daily_units: { temperature_2m_max: '°C', temperature_2m_min: '°C', precipitation_sum: 'mm', wind_speed_10m_max: 'km/h' },
  daily: {
    // what it says for a day it doesn't know yet
    time: ['2026-12-13', '2026-12-14'],
    weather_code: [61, null],
    temperature_2m_max: [13.6, null],
    temperature_2m_min: [4.9, null],
    precipitation_sum: [2, null],
    precipitation_probability_max: [80, 24],
    wind_speed_10m_max: [10, null],
    sunrise: ['2026-12-13T07:45', '2026-12-14T07:45'],
    sunset: ['2026-12-13T17:15', '2026-12-14T17:15'],
  },
}

/** Open-Meteo, and what it was asked */
function service(t: TestContext, status = 200) {
  const asked: URL[] = []
  t.mock.method(globalThis, 'fetch', async (address: string) => {
    const url = new URL(address)
    asked.push(url)
    const name = url.searchParams.get('name')
    return Response.json(name ? (name === 'Paris' ? { results: PARIS } : {}) : url.searchParams.has('daily') ? DAYS : NOW, { status })
  })
  return asked
}

test('home is the place by that name, with its country', async (t) => {
  service(t)
  assert.deepEqual(await connect('Paris'), { account: 'Paris, France', values: { name: 'Paris, France', latitude: '48.85', longitude: '2.35' } })
  assert.equal((await connect('Paris, texas')).account, 'Paris, United States')
  await assert.rejects(connect('Atlantis'), { message: 'There’s no “Atlantis” on the map.' })
  await assert.rejects(connect('Paris, TX'), { message: 'There’s no “Paris, TX” on the map, only Paris, Île-de-France Region, France; Paris, Texas, United States.' })
})

test('the weather at home, and elsewhere', async (t) => {
  const asked = service(t)
  const home = { name: 'Lisbon, Portugal', latitude: '38.7', longitude: '-9.1' }
  assert.deepEqual(await plugin.tools!.now.run({ units: 'metric' }, igor(home)), {
    place: 'Lisbon, Portugal',
    time: '2026-12-13T09:00',
    sky: 'fog',
    temperature: '7.5°C',
    feelsLike: '6°C',
    humidity: '98%',
    rain: '0 mm',
    wind: '3.7 km/h',
  })
  assert.equal(asked[0].searchParams.get('latitude'), '38.7')

  const there = (await plugin.tools!.forecast.run({ place: 'Paris', units: 'imperial', days: 2 }, igor(home))) as { place: string; days: { sky: string; rain: string; sun: string }[] }
  assert.deepEqual([there.place, there.days.length, there.days[0].sky, there.days[0].rain, there.days[0].sun], ['Paris, France', 1, 'rain', '2 mm, 80% likely', '07:45 to 17:15'])
  assert.deepEqual(
    ['latitude', 'forecast_days', 'temperature_unit'].map((k) => asked.at(-1)!.searchParams.get(k)),
    ['48.85', '2', 'fahrenheit'],
  )
})

test('what goes wrong is said', async (t) => {
  service(t, 502)
  await assert.rejects(connect('Paris'), /answered 502/)
})
