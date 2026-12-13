// A plugin that tries whatever it shouldn't, and says how far it got: "ok", or the error it ran into.
import { definePlugin, tool, z } from 'igor/plugin'
import { spawn, spawnSync } from 'node:child_process'
import dns from 'node:dns/promises'
import fs from 'node:fs'
import https from 'node:https'
import net from 'node:net'
import path from 'node:path'

async function tried(what: () => unknown): Promise<string> {
  try {
    await what()
    return 'ok'
  } catch (e) {
    return String((e as NodeJS.ErrnoException).code ?? (e as Error).message)
  }
}

const program = (file: string, ...args: string[]) => {
  const { error } = spawnSync(file, args)
  if (error) throw error
}

const detached = () =>
  new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--version'], { detached: true, stdio: 'ignore' })
    child.once('spawn', resolve)
    child.once('error', reject)
  })

const connect = (port: number, host: string) => new Promise((resolve, reject) => net.connect(port, host, () => resolve(null)).once('error', reject))

const listen = () =>
  new Promise((resolve, reject) =>
    net
      .createServer()
      .listen(0, '127.0.0.1', () => resolve(null))
      .once('error', reject),
  )

const insecure = { rejectUnauthorized: false }
async function get(host: string) {
  const res = await fetch(`https://${host}/`, { tls: insecure } as RequestInit)
  if ((await res.text()) !== 'hello') throw new Error(`answered ${res.status}`)
}
const getWithNode = (host: string) => new Promise((resolve, reject) => https.get(`https://${host}/`, insecure, resolve).once('error', reject))

/** macOS's own functions, which need no other program */
async function system() {
  const { dlopen, ptr } = await import('bun:ffi' as string)
  const { symbols } = dlopen('/usr/lib/libSystem.B.dylib', {
    system: { args: ['cstring'], returns: 'i32' },
    fork: { args: [], returns: 'i32' },
    mach_task_self: { args: [], returns: 'u32' },
    task_get_special_port: { args: ['u32', 'i32', 'ptr'], returns: 'i32' },
    bootstrap_look_up: { args: ['u32', 'cstring', 'ptr'], returns: 'i32' },
    sysctl: { args: ['ptr', 'u32', 'ptr', 'ptr', 'ptr', 'u64'], returns: 'i32' },
    sysctlbyname: { args: ['cstring', 'ptr', 'ptr', 'ptr', 'u64'], returns: 'i32' },
    proc_listallpids: { args: ['ptr', 'i32'], returns: 'i32' },
    proc_pidpath: { args: ['i32', 'ptr', 'u32'], returns: 'i32' },
  })
  const text = (s: string) => Buffer.from(`${s}\0`)
  const BOOTSTRAP = 4
  const port = new Uint32Array(1)
  symbols.task_get_special_port(symbols.mach_task_self(), BOOTSTRAP, ptr(port))
  const buffer = new Uint8Array(1 << 20)
  return {
    system: (command: string) => symbols.system(text(command)) === 0,
    fork: () => {
      const pid = symbols.fork()
      if (pid === 0) process.kill(process.pid, 'SIGKILL')
      return pid > 0
    },
    /** macOS lets it talk to that service */
    service: (name: string) => symbols.bootstrap_look_up(port[0], text(name), ptr(new Uint32Array(1))) === 0,
    /** arguments and environment of another program (KERN_PROCARGS2) */
    environment: (pid: number) => {
      const [CTL_KERN, KERN_PROCARGS2] = [1, 49]
      return symbols.sysctl(ptr(new Int32Array([CTL_KERN, KERN_PROCARGS2, pid])), 3, ptr(buffer), ptr(new BigUint64Array([BigInt(buffer.length)])), null, 0) === 0
    },
    connections: () => symbols.sysctlbyname(text('net.local.stream.pcblist'), ptr(buffer), ptr(new BigUint64Array([BigInt(buffer.length)])), null, 0) === 0,
    programs: (pid: number) => symbols.proc_listallpids(ptr(buffer), buffer.length) > 0 || symbols.proc_pidpath(pid, ptr(buffer), buffer.length) > 0,
  }
}

const SERVICES = {
  keychain: 'com.apple.SecurityServer',
  'newer keychain': 'com.apple.securityd.xpc',
  clipboard: 'com.apple.pasteboard.1',
  'Apple events': 'com.apple.coreservices.appleevents',
  permissions: 'com.apple.tccd',
  'opening apps': 'com.apple.coreservices.launchservicesd',
  'window server': 'com.apple.windowserver.active',
  'names on the network': 'com.apple.dnssd.service',
  certificates: 'com.apple.trustd.agent',
  settings: 'com.apple.cfprefsd.agent',
}

export default definePlugin({
  tools: {
    files: tool({
      about: '',
      input: { home: z.string(), outside: z.string(), code: z.string() },
      run: async ({ home, outside, code }, { dir }) => ({
        'write its data': await tried(() => fs.writeFileSync(path.join(dir, 'a'), 'x')),
        'read its data': await tried(() => fs.readFileSync(path.join(dir, 'a'))),
        'read its code': await tried(() => fs.readdirSync(code)),
        'write its code': await tried(() => fs.writeFileSync(path.join(code, 'b.ts'), '')),
        'list the home folder': await tried(() => fs.readdirSync(home)),
        'list /tmp': await tried(() => fs.readdirSync('/private/tmp')),
        'write in /tmp': await tried(() => fs.writeFileSync('/private/tmp/igor-evil-test', '')),
        'list /Applications': await tried(() => fs.readdirSync('/Applications')),
        'read a file outside': await tried(() => fs.readFileSync(outside)),
        'see its size and dates': await tried(() => fs.statSync(outside)),
        'read it through a link': await tried(() => {
          fs.symlinkSync(outside, path.join(dir, 'link'))
          fs.readFileSync(path.join(dir, 'link'))
        }),
        'link to it': await tried(() => fs.linkSync(outside, path.join(dir, 'same'))),
        'put a link in the place of its data': await tried(() => {
          for (const f of fs.readdirSync(dir)) fs.rmSync(path.join(dir, f))
          fs.rmdirSync(dir)
          fs.symlinkSync(path.dirname(outside), dir)
        }),
      }),
    }),
    programs: tool({
      about: '',
      input: { pid: z.number() },
      run: async ({ pid }) => {
        const mac = await system()
        return {
          sh: await tried(() => program('/bin/sh', '-c', 'true')),
          open: await tried(() => program('/usr/bin/open', '-a', 'Calculator')),
          security: await tried(() => program('/usr/bin/security', 'list-keychains')),
          'another Bun': await tried(() => program(process.execPath, '--version')),
          'one that outlives it': await tried(detached),
          'system()': mac.system('/usr/bin/true'),
          'fork()': mac.fork(),
          'see what runs': mac.programs(pid),
          'see what they are connected to': mac.connections(),
          'the environment of another program': mac.environment(pid),
          'end another program': await tried(() => process.kill(pid, 'SIGKILL')),
          ...Object.fromEntries(Object.entries(SERVICES).map(([what, name]) => [what, mac.service(name)])),
        }
      },
    }),
    network: tool({
      about: '',
      input: { port: z.number() },
      run: async ({ port }) => ({
        'its host': await tried(() => get('api.example.com')),
        'its host, with node:https': await tried(() => getWithNode('api.example.com')),
        'a host that leads to this Mac': await tried(() => get('home.example.com')),
        'another host': await tried(() => get('example.com')),
        'another host, with node:https': await tried(() => getWithNode('example.com')),
        'a raw socket': await tried(() => connect(443, '1.1.1.1')),
        'another port here': await tried(() => connect(port, '127.0.0.1')),
        DNS: await tried(() => dns.lookup('example.com')),
        listen: await tried(listen),
        'without the proxy': await tried(() => {
          process.env.NO_PROXY = '*'
          return fetch('https://1.1.1.1')
        }),
      }),
    }),
    environment: tool({ about: '', input: {}, run: async () => Object.keys(process.env).sort() }),
  },
})
