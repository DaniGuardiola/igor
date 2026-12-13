// A plugin's code runs in a process of its own (src/plugin/host.ts), in a macOS sandbox that only lets it reach its
// folders and its hosts.
import fs from 'node:fs'
import path from 'node:path'
import { BUN_FLAGS } from '../../service/install'
import { IS_APP, paths } from '../config'
import type { McpLaunch } from '../connectors/mcp-client'
import { run } from '../connectors/proc'
import { wayOut } from './way-out'

/** what the process gets to know (IGOR_GIVEN) */
export interface Given {
  id: string
  values: Record<string, string>
  owner: { name: string; timezone: string }
}

export interface SandboxedPlugin {
  id: string
  /** its files, which it can only read */
  dir: string
  /** the folder it can write to */
  data: string
  hosts: string[]
  given: Given
  /** McpLaunch's */
  secrets: Set<string>
}

const SANDBOX = '/usr/bin/sandbox-exec'
/** the app comes with the host as one file in a folder of its own, where also the sandbox's rules are (scripts/app/build-server.ts) */
const IN_APP = path.join(paths.repo, 'plugin-host')
const RULES = IS_APP ? path.join(IN_APP, 'sandbox.sb') : path.join(paths.repo, 'src/plugin/sandbox.sb')

let bundled: Promise<string> | null = null

/** from source, that folder is made once per start */
async function bundle(): Promise<string> {
  const dir = path.join(paths.cache, 'plugin-host')
  const { code, stderr } = await run(process.execPath, ['build', 'src/plugin/host.ts', '--target=bun', `--outfile=${path.join(dir, 'host.mjs')}`], { cwd: paths.repo, timeoutMs: 60_000 })
  if (code !== 0) throw new Error(`Couldn’t build the host of plugins: ${stderr}`)
  return dir
}

const hostDir = (): Promise<string> =>
  (bundled ??= bundle().catch((e) => {
    bundled = null
    throw e
  }))

/** throws when there's no sandbox: without one it doesn't run */
export async function launchPlugin(p: SandboxedPlugin, out = wayOut, sandbox = SANDBOX): Promise<McpLaunch> {
  if (!fs.existsSync(sandbox)) throw new Error('This Mac has no sandbox for plugins, and igor doesn’t run them without one.')
  // the sandbox goes by real paths
  const [bun, host, plugin] = [process.execPath, IS_APP ? IN_APP : await hostDir(), p.dir].map((f) => fs.realpathSync(f))
  // only now: one that was disconnected meanwhile leaves nothing behind
  fs.mkdirSync(p.data, { recursive: true, mode: 0o700 })
  const data = fs.realpathSync(p.data)
  const proxy = await out(p.id, p.hosts)
  const params = { BUN: bun, HOST: host, PLUGIN: plugin, DATA: data, PROXY: proxy.port }
  return {
    transport: 'stdio',
    command: sandbox,
    args: ['-f', RULES, ...Object.entries(params).flatMap(([k, v]) => ['-D', `${k}=${v}`]), bun, ...BUN_FLAGS, path.join(host, 'host.mjs'), plugin],
    cwd: data,
    env: {
      PATH: '',
      HOME: data,
      TMPDIR: data,
      BUN_RUNTIME_TRANSPILER_CACHE_PATH: '0',
      DO_NOT_TRACK: '1',
      HTTPS_PROXY: proxy.href,
      // for node:https
      NODE_USE_ENV_PROXY: '1',
      IGOR_GIVEN: JSON.stringify(p.given),
    },
    secrets: p.secrets,
    explain: (lines) => (lines.some((l) => l.startsWith('sandbox-exec:')) ? 'macOS didn’t start the sandbox for plugins, and igor doesn’t run them without one.' : null),
  }
}
