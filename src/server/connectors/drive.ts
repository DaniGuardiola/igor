// Proton Drive through Proton's official `proton-drive` CLI, called directly (one short process per
// call, JSON output). Download: https://proton.me/download/drive/cli/index.html
import fs from 'node:fs'
import path from 'node:path'
import { HOME } from '../config'
import type { ToolContext } from '../tools/types'
import { broken, checkLocalFile, downloadDir, errMsg, expandHome, fail, json, needsSetup, readValues, ready, terminalSteps, type ConnectorDef, type NativeTool } from './common'
import { childEnv, resolveBin, run } from './proc'
import { ownerName } from '../owner'

const ID = 'drive'
const NOT_INSTALLED = "Proton Drive needs a program called proton-drive, which isn't here."
const STEPS = terminalSteps({ program: 'proton-drive', from: 'https://proton.me/download/drive/cli/index.html', login: 'proton-drive auth login' })
const TIMEOUT = 180_000
/** uploads (up to 2 GB) and downloads: the CLI call and the tool's deadline */
const TRANSFER_TIMEOUT = 30 * 60_000

function bin() {
  const v = readValues(ID) ?? {}
  return resolveBin(expandHome(v.executable?.trim() || 'proton-drive'))
}

async function cli(args: string[], ctx?: ToolContext, timeoutMs = TIMEOUT): Promise<string> {
  const b = bin()
  if (!b) throw new Error(NOT_INSTALLED)
  const r = await run(b, args, { timeoutMs, signal: ctx?.signal, env: childEnv(), cwd: HOME })
  const out = r.stdout.trim()
  if (r.code !== 0) {
    const msg = (r.stderr.trim() || out).split('\n').filter(Boolean).slice(-3).join(' ')
    if (/log ?in|auth|session|unauthori[sz]ed/i.test(msg)) throw new Error(`Proton Drive is signed out — ask ${ownerName()} to run \`proton-drive auth login\` on the Mac.`)
    throw new Error(`Proton Drive: ${msg || `failed (exit ${r.code})`}`)
  }
  // the CLI reports some errors on stdout with exit 0
  if (/^(Path ".*" not supported|Error:|Node not found)/i.test(out)) throw new Error(`Proton Drive: ${out.split('\n')[0]}`)
  return out
}

interface Node {
  name?: { ok: boolean; value?: string }
  type?: string
  mediaType?: string
  totalStorageSize?: number
  modificationTime?: string
  creationTime?: string
  isShared?: boolean
  isSharedByUrl?: boolean
  ownedBy?: { email?: string }
}

export function summarize(n: Node) {
  return {
    name: n.name?.ok ? n.name.value : '(name not readable)',
    type: n.type,
    ...(n.type === 'file' ? { size: n.totalStorageSize, mime: n.mediaType } : {}),
    modified: n.modificationTime,
    ...(n.isShared || n.isSharedByUrl ? { shared: true } : {}),
  }
}

const remote = (p: unknown, what = 'path') => {
  if (typeof p !== 'string' || !p.startsWith('/')) throw new Error(`${what} must be a Drive path starting with /my-files (got ${JSON.stringify(p)}).`)
  return p
}
const remotes = (v: unknown, what = 'paths') => {
  const list = Array.isArray(v) ? v : [v]
  if (!list.length) throw new Error(`Pass at least one path in ${what}.`)
  return list.map((p) => remote(p, what))
}

function tool(
  name: string,
  description: string,
  effect: NativeTool['effect'],
  properties: Record<string, unknown>,
  required: string[],
  fn: (a: any, ctx: ToolContext) => Promise<unknown>,
  timeoutMs?: number,
): NativeTool {
  return {
    name,
    ...(timeoutMs ? { timeoutMs } : {}),
    description,
    effect,
    inputSchema: { type: 'object', properties, required, additionalProperties: false },
    async run(args, ctx) {
      try {
        const r = await fn(args ?? {}, ctx)
        if (typeof r === 'string') return { content: [{ type: 'text', text: r }] }
        if (r && typeof r === 'object' && 'content' in (r as object)) return r as any
        return json(r)
      } catch (e) {
        return fail(errMsg(e))
      }
    },
  }
}

function walk(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)]))
}

export const driveTools = (): NativeTool[] => [
  tool(
    'list',
    'List a Drive folder (start with /my-files; go into subfolders instead of listing everything). Escape "/" inside a name with a backslash.',
    'read',
    { path: { type: 'string', description: 'e.g. /my-files/docs' } },
    [],
    async (a, ctx) => {
      const p = a.path ? remote(a.path) : '/my-files'
      const nodes = JSON.parse((await cli(['filesystem', 'list', '-j', p], ctx)) || '[]') as Node[]
      const items = nodes.map(summarize).sort((x, y) => (x.type === y.type ? String(x.name).localeCompare(String(y.name)) : x.type === 'folder' ? -1 : 1))
      return { path: p, count: items.length, items: items.slice(0, 300), ...(items.length > 300 ? { note: `Showing 300 of ${items.length}.` } : {}) }
    },
  ),
  tool('info', 'Details of one Drive file or folder.', 'read', { path: { type: 'string' } }, ['path'], async (a, ctx) =>
    summarize(JSON.parse(await cli(['filesystem', 'info', '-j', remote(a.path)], ctx))),
  ),
  tool(
    'download',
    "Download a Drive file (or folder) to igor's files folder and return the local path(s). Short text files are included and images shown. Proton Docs/Sheets can't be downloaded. Use the path to attach it to an email or message.",
    'read',
    { path: { type: 'string' } },
    ['path'],
    async (a, ctx) => {
      const dir = downloadDir(ID)
      await cli(['filesystem', 'download', '-f', 'rename', '-d', 'merge', remote(a.path), dir], ctx, TRANSFER_TIMEOUT)
      const files = walk(dir)
      if (!files.length) return "Nothing was downloaded (Proton Docs and Sheets can't be downloaded; open them in Proton Drive)."
      const content: any[] = [{ type: 'text', text: JSON.stringify({ files: files.slice(0, 100).map((f) => ({ path: f, size: fs.statSync(f).size })) }) }]
      if (files.length === 1) {
        const f = files[0]
        const size = fs.statSync(f).size
        const ext = path.extname(f).toLowerCase()
        const images: Record<string, string> = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp' }
        if (images[ext] && size <= 3_500_000) content.push({ type: 'image', data: fs.readFileSync(f).toString('base64'), mimeType: images[ext] })
        else if (['.txt', '.md', '.csv', '.json', '.xml', '.html', '.ics', '.vcf', '.log', '.yaml', '.yml'].includes(ext) && size <= 200_000)
          content.push({ type: 'text', text: fs.readFileSync(f, 'utf8').slice(0, 50_000) })
      }
      return { content }
    },
    TRANSFER_TIMEOUT,
  ),
  tool(
    'upload',
    "Upload local files (from igor's files folder or a temp folder) into a Drive folder. Look at the target folder first and name files like the ones already there. onConflict: rename (default), new_revision (replace content, keeps history) or skip.",
    'write',
    {
      files: { type: 'array', items: { type: 'string' }, description: 'absolute local paths' },
      folder: { type: 'string', description: 'Drive folder, e.g. /my-files/docs' },
      onConflict: { type: 'string', enum: ['rename', 'new_revision', 'skip'] },
    },
    ['files', 'folder'],
    async (a, ctx) => {
      const local = (Array.isArray(a.files) ? a.files : [a.files]).map((p: unknown) => checkLocalFile(p, 2_000_000_000))
      const strategy = a.onConflict === 'new_revision' ? 'create-new-revision' : a.onConflict === 'skip' ? 'skip' : 'rename'
      await cli(['filesystem', 'upload', '-f', strategy, '-d', 'merge', ...local, remote(a.folder, 'folder')], ctx, TRANSFER_TIMEOUT)
      return `Uploaded ${local.length} file${local.length === 1 ? '' : 's'} to ${a.folder}.`
    },
    TRANSFER_TIMEOUT,
  ),
  tool('create_folder', 'Create a folder inside a Drive folder.', 'write', { parent: { type: 'string' }, name: { type: 'string' } }, ['parent', 'name'], async (a, ctx) => {
    await cli(['filesystem', 'create-folder', remote(a.parent, 'parent'), String(a.name)], ctx)
    return `Created ${a.parent.replace(/\/$/, '')}/${a.name}.`
  }),
  tool('rename', 'Rename a Drive file or folder (newName is just the name, not a path).', 'write', { path: { type: 'string' }, newName: { type: 'string' } }, ['path', 'newName'], async (a, ctx) => {
    await cli(['filesystem', 'rename', remote(a.path), String(a.newName)], ctx)
    return `Renamed to ${a.newName}.`
  }),
  tool('move', 'Move Drive files/folders into another folder.', 'write', { paths: { type: 'array', items: { type: 'string' } }, folder: { type: 'string' } }, ['paths', 'folder'], async (a, ctx) => {
    const ps = remotes(a.paths)
    await cli(['filesystem', 'move', ...ps, remote(a.folder, 'folder')], ctx)
    return `Moved ${ps.length} item${ps.length === 1 ? '' : 's'} to ${a.folder}.`
  }),
  tool('copy', 'Copy Drive files/folders into another folder.', 'write', { paths: { type: 'array', items: { type: 'string' } }, folder: { type: 'string' } }, ['paths', 'folder'], async (a, ctx) => {
    const ps = remotes(a.paths)
    await cli(['filesystem', 'copy', ...ps, remote(a.folder, 'folder')], ctx)
    return `Copied ${ps.length} item${ps.length === 1 ? '' : 's'} to ${a.folder}.`
  }),
  tool('trash', 'Move Drive files/folders to the trash (reversible with drive_restore).', 'write', { paths: { type: 'array', items: { type: 'string' } } }, ['paths'], async (a, ctx) => {
    const ps = remotes(a.paths)
    await cli(['filesystem', 'trash', ...ps], ctx)
    return `Moved ${ps.length} item${ps.length === 1 ? '' : 's'} to the trash.`
  }),
  tool('restore', 'Restore trashed Drive items.', 'write', { paths: { type: 'array', items: { type: 'string' } } }, ['paths'], async (a, ctx) => {
    const ps = remotes(a.paths)
    await cli(['filesystem', 'restore', ...ps], ctx)
    return `Restored ${ps.length} item${ps.length === 1 ? '' : 's'}.`
  }),
]

export const drive: ConnectorDef = {
  id: ID,
  name: 'Proton Drive',
  description: 'Your files in Proton Drive. For advanced users: it works through proton-drive, Proton’s program for the Terminal.',
  icon: 'hard-drive',
  capabilities: ['Browse folders', 'Download and read files', 'Upload, organise and rename', 'Trash and restore'],
  async health() {
    if (!bin()) return needsSetup(NOT_INSTALLED)
    if (!fs.existsSync(path.join(HOME, 'Library/Application Support/proton-drive-cli'))) return needsSetup('Proton Drive is signed out.')
    return ready
  },
  async deepCheck() {
    try {
      await cli(['filesystem', 'info', '-j', '/my-files'], undefined, 30_000)
      return ready
    } catch (e) {
      const m = errMsg(e)
      return /signed out/.test(m) ? needsSetup('Proton Drive is signed out.') : broken(m)
    }
  },
  native: { tools: driveTools },
  settings: [{ key: 'executable', label: 'proton-drive program', kind: 'text', placeholder: 'proton-drive', help: 'Leave empty to find it in the usual places (like ~/.local/bin).' }],
  setupHint: STEPS,
}
