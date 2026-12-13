// The only way from a plugin's sandbox to the internet: a proxy on this Mac that takes each plugin to the hosts it
// names in igor.json, and nowhere else. It sees names, never what is said: that stays between the plugin and the host.
import { randomBytes } from 'node:crypto'
import { lookup } from 'node:dns/promises'
import http from 'node:http'
import net, { type AddressInfo } from 'node:net'
import os from 'node:os'
import { logger } from '../log'

const log = logger('plugins')

/** private networks, and what isn't one machine on the internet */
const inside = new net.BlockList()
for (const [address, bits] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.168.0.0', 16],
  ['224.0.0.0', 3],
] as const)
  inside.addSubnet(address, bits, 'ipv4')
for (const [address, bits] of [
  ['::', 96],
  ['fc00::', 7],
  ['fe80::', 10],
  ['ff00::', 8],
] as const)
  inside.addSubnet(address, bits, 'ipv6')

/** this Mac and the networks it's in now: with IPv6 they have public addresses, too */
function around(): net.BlockList {
  const list = new net.BlockList()
  for (const { address, cidr, family } of Object.values(os.networkInterfaces()).flatMap((i) => i ?? []))
    if (cidr) list.addSubnet(address, Number(cidr.split('/')[1]), family === 'IPv6' ? 'ipv6' : 'ipv4')
  return list
}

export const isInside = (address: string) => [inside, around()].some((list) => list.check(address, net.isIPv6(address) ? 'ipv6' : 'ipv4'))

const connected = (address: string) =>
  new Promise<net.Socket>((resolve, reject) => {
    const s = net.connect(443, address, () => resolve(s))
    s.once('error', reject)
  })

/** A connection to a host on the internet. It goes to the address that was checked, so a name can't lead inside. */
export async function dial(host: string): Promise<net.Socket> {
  const outside = (await lookup(host, { all: true, order: 'ipv4first' })).filter(({ address }) => !isInside(address))
  if (!outside.length) throw new Error('its address is inside this network')
  let failure: unknown
  for (const { address } of outside) {
    try {
      return await connected(address)
    } catch (e) {
      failure = e
    }
  }
  throw failure
}

/** how many of a plugin's wrong turns are written down, so that it can't fill the log */
const NOTED = 20

export function createWayOut(to = dial) {
  /** by the password of one start of a plugin */
  const plugins = new Map<string, { id: string; hosts: string[]; noted: Set<string> }>()
  let port: Promise<number> | null = null

  const server = http.createServer((_, res) => res.writeHead(403, { connection: 'close' }).end())
  server.on('connect', async (req: http.IncomingMessage, client: net.Socket, head: Buffer) => {
    client.on('error', () => {})
    const refuse = (status: string) => client.end(`HTTP/1.1 ${status}\r\n\r\n`)
    const key = Buffer.from(/^Basic (\S+)$/i.exec(req.headers['proxy-authorization'] ?? '')?.[1] ?? '', 'base64').toString()
    const plugin = plugins.get(key)
    if (!plugin) return refuse('407 Proxy Authentication Required')
    const note = (what: string) => {
      if (plugin.noted.size >= NOTED || plugin.noted.has(what)) return
      plugin.noted.add(what)
      log.warn(`${plugin.id}: ${what}`)
    }
    const host = plugin.hosts.find((h) => req.url!.toLowerCase() === `${h}:443`)
    if (!host) {
      note(`wanted ${req.url!.slice(0, 200).replace(/:443$/, '')}`)
      return refuse('403 Forbidden')
    }
    try {
      const there = await to(host)
      there.on('error', () => client.destroy())
      client.on('close', () => there.destroy())
      if (client.destroyed) return there.destroy()
      client.write('HTTP/1.1 200 Connection Established\r\n\r\n')
      there.write(head)
      client.pipe(there).pipe(client)
    } catch (e) {
      note(`couldn't get to ${host}: ${(e as Error).message}`)
      refuse('502 Bad Gateway')
    }
  })
  // a plugin that opens ever more of them would leave igor without any
  server.maxConnections = 256
  server.unref()

  const listen = () =>
    new Promise<number>((resolve, reject) => {
      server.once('error', reject)
      server.listen(0, '127.0.0.1', () => resolve((server.address() as AddressInfo).port))
    })

  /** the proxy as one start of a plugin sees it: where it is, with a password that is good for these hosts */
  return async function wayOut(id: string, hosts: string[]): Promise<URL> {
    port ??= listen()
    const url = new URL(`http://127.0.0.1:${await port}`)
    url.username = id
    url.password = randomBytes(16).toString('hex')
    plugins.set(`${id}:${url.password}`, { id, hosts, noted: new Set() })
    return url
  }
}

export type WayOut = ReturnType<typeof createWayOut>
export const wayOut = createWayOut()
