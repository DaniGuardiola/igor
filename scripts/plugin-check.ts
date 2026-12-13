// The rules for what is in a plugin's folder: ours in plugins/ (`bun test` runs them all) and other people's, before a
// person looks at theirs. The ones about its text keep it readable; that it's harmless is the sandbox's work.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { effectIn, toolName } from '../src/shared/plugin'
import { type Pack, packFolder, parseManifest, writePack } from '../src/server/plugins/pack'

export const ROOT = path.resolve(import.meta.dirname, '..')

const NODE_MODULES = new Set(['crypto', 'buffer', 'path', 'fs', 'fs/promises', 'url', 'util', 'zlib'].map((m) => `node:${m}`))
const LICENCES =
  /\bMIT License\b|Permission is hereby granted, free of charge|Permission to use, copy, modify, and\/or distribute|Redistribution and use in source and binary forms|Apache License|Mozilla Public License/
const SHAPES = new Set('svg g defs title desc path circle ellipse rect line polyline polygon linearGradient radialGradient stop clipPath mask use symbol pattern style filter'.split(' '))

/** a folder for one run of this, gone when it ends */
export function tempDir(): string {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'igor-plugin-')))
  process.on('exit', () => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}

/** Everything that can be said without running it. A folder that can't be packed has one problem: that. */
export function problems(dir: string, other: boolean): string[] {
  try {
    const read = (file: string) => fs.readFileSync(path.join(dir, file), 'utf8')
    if (!other && parseManifest(read('igor.json')).builtin) return [...ofManifest(read('igor.json')), ...ofIcon(read('icon.svg'))]
    const { files } = packFolder(dir)
    const code = Object.keys(files).filter((f) => f.endsWith('.ts'))
    return [
      ...ofManifest(files['igor.json']),
      ...ofIcon(files['icon.svg']),
      ...code.flatMap((f) => ofCode(f, files)),
      ...ofSkills(files),
      ...(other && !LICENCES.test(files.LICENSE ?? '') ? ['LICENSE has to be MIT, BSD, ISC, Apache-2.0 or MPL-2.0.'] : []),
    ]
  } catch (e) {
    return [(e as Error).message]
  }
}

function ofManifest(json: string): string[] {
  const m = parseManifest(json)
  const raw = JSON.parse(json)
  const out = notInSchema(raw, m)
  // what's between strings is only looks
  if (json.replace(/("(?:[^"\\]|\\.)*")|\s+/g, '$1') !== JSON.stringify(raw)) out.push('igor.json has a field twice, or letters written as codes.')
  const tools = new Map<string, string>()
  for (const tool of Object.keys(m.tools).filter((t) => effectIn(m, t) !== 'off')) {
    const name = toolName(m.id, tool)
    if (tools.has(name)) out.push(`The tools "${tools.get(name)}" and "${tool}" would both be ${name}.`)
    tools.set(name, tool)
    const t = m.tools[tool]
    if (effectIn(m, tool) !== 'read' && effectIn(m, tool) !== 'write' && (typeof t === 'string' || !(t.said || t.line))) out.push(`igor asks before "${tool}", so it needs "said" or "line".`)
  }
  return out
}

/** Fields igor would ignore: a word somebody got wrong, or something a reviewer takes for real. */
function notInSchema(raw: unknown, known: any, at = ''): string[] {
  if (!raw || typeof raw !== 'object') return raw === known ? [] : [`igor.json: ${at} has spaces around it.`]
  return Object.entries(raw).flatMap(([k, v]) => {
    const name = at ? `${at}.${k}` : k
    return Object.hasOwn(known, k) ? notInSchema(v, known[k], name) : [`igor.json: ${name} isn't a field.`]
  })
}

function ofIcon(svg: string): string[] {
  const out: string[] = []
  const bad = (why: string) => void out.push(`icon.svg ${why}.`)
  const box = /<svg\b[^>]*?\sviewBox\s*=\s*["']([^"']*)["']/
    .exec(svg)?.[1]
    .trim()
    .split(/[\s,]+/)
    .map(Number)
  if (box?.length !== 4 || !(box[2] > 0) || box[2] !== box[3]) bad('needs a square viewBox')
  if (Buffer.byteLength(svg) > 10_240) bad('is bigger than 10 KB')
  for (const tag of new Set([...svg.matchAll(/<\/?([A-Za-z][\w:.-]*)/g)].map((m) => m[1]))) if (!SHAPES.has(tag) && !/^fe(?!Image)[A-Z]/.test(tag)) bad(`can't have <${tag}>`)
  for (const [, to] of svg.matchAll(/(?:href\s*=\s*|url\(\s*)["']?([^"')]*)/gi)) if (!to.startsWith('#')) bad(`can't point to ${to}`)
  if (/\son\w+\s*=|@import|<!(?!--)|<\?(?!xml\s)|&#|\\/i.test(svg)) bad('can only have shapes')
  return out
}

function ofCode(file: string, files: Record<string, string>): string[] {
  const out: string[] = []
  const bad = (why: string) => void out.push(`${file} ${why}.`)
  // without `macro: false` it would run what is imported "with { type: 'macro' }", right here
  const ts = new Bun.Transpiler({ loader: 'ts', macro: false as never })
  let imports: string[]
  let code: string
  try {
    imports = ts.scanImports(files[file]).map((i) => i.path)
    // without comments and types, and written in one way
    code = ts.transformSync(files[file])
  } catch (e) {
    return [`${file} can't be read: ${(e as Error).message}.`]
  }
  for (const from of imports) {
    const own = path.posix.join(path.posix.dirname(file), from)
    if (from === 'igor/plugin' || NODE_MODULES.has(from)) continue
    if (!from.startsWith('.') || ![own, `${own}.ts`, `${own}/index.ts`].some((f) => Object.hasOwn(files, f))) bad(`can't import "${from}"`)
  }
  if (/\b(eval|Function)\(|\.constructor\(/.test(code)) bad('makes code from text')
  if (/\bimport\((?!(["'])[^"']*\1[,)])/.test(code)) bad('imports something only known when it runs')
  if (/\brequire\(|\bBun[.[]|\bprocess\.(binding|dlopen|getBuiltinModule|mainModule)\b/.test(code)) bad('uses more than igor/plugin and the modules a plugin may import')
  if (files[file].split('\n').some((l) => l.length > 500)) bad('has a line of more than 500 characters')
  return out
}

function ofSkills(files: Record<string, string>): string[] {
  const names = Object.keys(files).filter((f) => f.startsWith('skills/'))
  return [...new Set(names.map((f) => f.split('/').slice(0, 2).join('/')))].flatMap((folder) => {
    const head = /^---\n([\s\S]*?)\n---\n/.exec(files[`${folder}/SKILL.md`] ?? '')?.[1] ?? ''
    return /^name: *\S/m.test(head) && /^description: *\S/m.test(head) ? [] : [`${folder} needs a SKILL.md that starts with a name and a description.`]
  })
}

// ---------------------------------------------------------------------------------------------
// Names
// ---------------------------------------------------------------------------------------------

export interface Named {
  id: string
  name: string
}

/** whether somebody could take a new plugin for one that's there */
export function taken(p: Named, others: Named[]): string[] {
  const plain = (s: string) =>
    s
      .normalize('NFKC')
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]/gu, '')
  return others.flatMap((o) =>
    p.id === o.id
      ? [`The id ${o.id} is taken.`]
      : near(p.id, o.id) || near(plain(p.name), plain(o.name))
        ? [`It reads like ${o.name} (${o.id}): it needs another ${near(p.id, o.id) ? 'id' : 'name'}.`]
        : [],
  )
}

/** the same, or one letter more, less or different */
function near(a: string, b: string): boolean {
  if (a.length > b.length) [a, b] = [b, a]
  let i = 0
  while (i < a.length && a[i] === b[i]) i++
  return a.slice(a.length === b.length ? i + 1 : i) === b.slice(i + 1)
}

// ---------------------------------------------------------------------------------------------
// Running it, in the sandbox
// ---------------------------------------------------------------------------------------------

const missing = (a: string[], b: string[]) => a.filter((x) => !b.includes(x)).join(', ')

/** It starts as it would in igor, and its tools are the ones in igor.json. */
export async function starts(p: Pack): Promise<string[]> {
  if (!p.manifest.hosts) return []
  const { launchPlugin } = await import('../src/server/plugins/sandbox')
  const tmp = tempDir()
  const [dir, data] = [path.join(tmp, 'plugin'), path.join(tmp, 'data')]
  writePack(p, dir)
  fs.mkdirSync(data)
  const { id, hosts, tools } = p.manifest
  const client = new Client({ name: 'igor', version: '1' })
  let said = ''
  try {
    const launch = await launchPlugin({ id, dir, data, hosts, given: { id, values: {}, owner: { name: 'Sam', timezone: 'Europe/Lisbon' } }, secrets: new Set() })
    if (launch.transport !== 'stdio') throw new Error('a plugin runs on this Mac')
    const { command, args, cwd } = launch
    const env = Object.fromEntries(Object.entries(launch.env).flatMap(([k, v]) => (v === undefined ? [] : [[k, v]])))
    const transport = new StdioClientTransport({ command, args, cwd, env, stderr: 'pipe' })
    transport.stderr!.on('data', (d) => (said = (said + d).slice(-2000)))
    await client.connect(transport, { timeout: 20_000 })
    const has = (await client.listTools(undefined, { timeout: 20_000 })).tools.map((t) => t.name)
    const says = Object.keys(tools)
    return [...(missing(has, says) ? [`Not in igor.json, but in its code: ${missing(has, says)}.`] : []), ...(missing(says, has) ? [`In igor.json, but not in its code: ${missing(says, has)}.`] : [])]
  } catch (e) {
    return [`It doesn't start: ${(e as Error).message} ${said}`.trim()]
  } finally {
    await client.close()
  }
}

/** Its own tests, where they can read igor's code and itself, and reach nothing: they may be somebody else's. */
export function tests(folder: string): string[] {
  const dir = fs.realpathSync(folder)
  const files = (fs.readdirSync(dir, { recursive: true }) as string[]).filter((f) => f.endsWith('.test.ts')).map((f) => path.join(dir, f))
  if (!files.length) return []
  const data = tempDir()
  const bun = fs.realpathSync(process.execPath)
  const params = Object.entries({ BUN: bun, HOST: ROOT, PLUGIN: dir, DATA: data, PROXY: '1' }).flatMap(([k, v]) => ['-D', `${k}=${v}`])
  const flags = ['--config=/dev/null', '--no-env-file', '--no-install', `--tsconfig-override=${ROOT}/tsconfig.json`]
  const r = spawnSync('/usr/bin/sandbox-exec', ['-f', path.join(ROOT, 'src/plugin/sandbox.sb'), ...params, bun, ...flags, 'test', ...files], {
    cwd: data,
    env: { PATH: '', HOME: data, TMPDIR: data, BUN_RUNTIME_TRANSPILER_CACHE_PATH: '0', DO_NOT_TRACK: '1' },
    encoding: 'utf8',
    timeout: 120_000,
    killSignal: 'SIGKILL',
  })
  return r.status === 0 ? [] : [`Its tests fail: ${(r.stderr || r.error?.message || '').slice(-2000)}`]
}
