import { definePlugin, tool, z } from 'igor/plugin'

/** WMO's weather codes */
const SKY: [upTo: number, string][] = [
  [0, 'clear'],
  [1, 'mostly clear'],
  [2, 'partly cloudy'],
  [3, 'overcast'],
  [48, 'fog'],
  [57, 'drizzle'],
  [63, 'rain'],
  [65, 'heavy rain'],
  [67, 'freezing rain'],
  [77, 'snow'],
  [82, 'showers'],
  [86, 'snow showers'],
  [99, 'thunderstorm'],
]
const sky = (code: number) => SKY.find(([upTo]) => code <= upTo)?.[1]

const UNITS = {
  metric: {},
  imperial: { temperature_unit: 'fahrenheit', wind_speed_unit: 'mph', precipitation_unit: 'inch' },
}

const input = {
  place: z.string().optional().describe('A city, also with its region or country ("Paris, Texas"); none: at home'),
  units: z.enum(['metric', 'imperial']).default('metric'),
}

async function get(url: string, params: Record<string, string>, signal: AbortSignal) {
  const res = await fetch(`${url}?${new URLSearchParams(params)}`, { signal }).catch(() => null)
  if (!res?.ok) throw new Error(`Open-Meteo ${res ? `answered ${res.status}` : 'can’t be reached'}. Try again in a moment.`)
  return res.json()
}

/** "Paris" is the biggest one, "Paris, Texas" the one in Texas */
async function find(place: string, signal: AbortSignal) {
  const [name, ...where] = place.split(',').map((s) => s.trim())
  const { results = [] } = await get('https://geocoding-api.open-meteo.com/v1/search', { name, count: '20' }, signal)
  const is = results.find((r: Record<string, unknown>) => where.every((w) => [r.admin1, r.country, r.country_code].some((x) => String(x).toLowerCase() === w.toLowerCase())))
  if (!is) {
    const others = results.slice(0, 5).map((r: Record<string, unknown>) => [r.name, r.admin1, r.country].filter(Boolean).join(', '))
    throw new Error(`There’s no “${place}” on the map${others.length ? `, only ${others.join('; ')}` : ''}.`)
  }
  return { name: [is.name, is.country].filter(Boolean).join(', '), latitude: String(is.latitude), longitude: String(is.longitude) }
}

async function weather(a: { place?: string; units: keyof typeof UNITS }, values: Record<string, string>, what: Record<string, string>, signal: AbortSignal) {
  const { name, latitude, longitude } = a.place ? await find(a.place, signal) : values
  return { place: name, ...(await get('https://api.open-meteo.com/v1/forecast', { latitude, longitude, timezone: 'auto', ...UNITS[a.units], ...what }, signal)) }
}

export default definePlugin({
  async connect({ values, signal }) {
    const home = await find(values.city, signal)
    return { account: home.name, values: home }
  },
  tools: {
    now: tool({
      about: 'The weather right now, at home or in another place.',
      input,
      async run(a, { values, signal }) {
        const current = 'temperature_2m,apparent_temperature,relative_humidity_2m,precipitation,weather_code,wind_speed_10m'
        const { place, current: is, current_units: in_ } = await weather(a, values, { current }, signal)
        return {
          place,
          time: is.time,
          sky: sky(is.weather_code),
          temperature: is.temperature_2m + in_.temperature_2m,
          feelsLike: is.apparent_temperature + in_.apparent_temperature,
          humidity: is.relative_humidity_2m + in_.relative_humidity_2m,
          rain: `${is.precipitation} ${in_.precipitation}`,
          wind: `${is.wind_speed_10m} ${in_.wind_speed_10m}`,
        }
      },
    }),
    forecast: tool({
      about: 'The weather of today and the days after it, a line a day, at home or in another place.',
      input: { ...input, days: z.number().int().min(1).max(16).default(7) },
      async run({ days, ...a }, { values, signal }) {
        const daily = 'weather_code,temperature_2m_max,temperature_2m_min,precipitation_sum,precipitation_probability_max,wind_speed_10m_max,sunrise,sunset'
        const { place, daily: is, daily_units: in_ } = await weather(a, values, { daily, forecast_days: String(days) }, signal)
        const line = (day: string, i: number) => ({
          day,
          sky: sky(is.weather_code[i]),
          high: is.temperature_2m_max[i] + in_.temperature_2m_max,
          low: is.temperature_2m_min[i] + in_.temperature_2m_min,
          rain: `${is.precipitation_sum[i]} ${in_.precipitation_sum}, ${is.precipitation_probability_max[i] ?? 0}% likely`,
          wind: `up to ${is.wind_speed_10m_max[i]} ${in_.wind_speed_10m_max}`,
          sun: `${is.sunrise[i].slice(11)} to ${is.sunset[i].slice(11)}`,
        })
        // the last one may not be known yet
        return { place, days: is.time.map(line).filter((_: unknown, i: number) => is.weather_code[i] !== null) }
      },
    }),
  },
})
