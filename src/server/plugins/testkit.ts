// Plugins for tests: folders on disk, and a GitHub that publishes them.
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import type { IndexEntry, PluginIndex } from './catalogue'
import { entryOf, type Pack, packFile, packFolder, treeUrl } from './pack'

export const ICON = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><circle cx="12" cy="12" r="10"/></svg>\n'
export const CODE = `import { definePlugin, tool } from 'igor/plugin'

export default definePlugin({ tools: { high_tide: tool({ about: 'When the water is high.', input: {}, run: async () => 'At noon.' }) } })
`
export const tides = {
  id: 'tides',
  version: '1.0.0',
  api: 1,
  name: 'Tides',
  about: 'High and low water.',
  category: 'travel',
  hosts: ['api.example.com'],
  tools: { high_tide: 'read' },
}

export const tempDir = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'igor-plugins-test-')))

/** a plugin's folder: `tides`, with what's different; null leaves a file out */
export function folder(manifest: Record<string, unknown> = {}, files: Record<string, string | Buffer | null> = {}, dir = tempDir()): string {
  const all = { 'igor.json': JSON.stringify({ ...tides, ...manifest }, null, 2) + '\n', 'icon.svg': ICON, 'index.ts': CODE, LICENSE: 'MIT License\n', ...files }
  fs.rmSync(dir, { recursive: true, force: true })
  for (const [name, content] of Object.entries(all)) {
    if (content === null) continue
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true })
    fs.writeFileSync(path.join(dir, name), content)
  }
  return dir
}

export const entry = (p: Pack, by: string | null = 'acme'): IndexEntry => entryOf(p, by, treeUrl(by ? `${by}/igor-plugins` : 'igor/igor', 'a'.repeat(40), ''))

/** where an index and its packs are published; `index` can be changed, and any other text served instead */
export async function publisher() {
  const asked: { url: string; etag: string | undefined }[] = []
  const at = { index: { n: 1, plugins: [], pulled: {} } as PluginIndex | string, packs: new Map<string, string>(), asked, url: '', close: () => void server.close() }
  const server = http.createServer((req, res) => {
    const etag = req.headers['if-none-match']
    asked.push({ url: req.url!, etag })
    const body = req.url === '/index.json' ? (typeof at.index === 'string' ? at.index : JSON.stringify(at.index)) : at.packs.get(req.url!.slice(1))
    const tag = `"${createHash('sha256')
      .update(body ?? '')
      .digest('hex')}"`
    if (body === undefined) res.writeHead(404).end()
    else if (etag === tag) res.writeHead(304).end()
    else res.writeHead(200, { ETag: tag }).end(body)
  })
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok))
  at.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  return Object.assign(at, {
    /** puts them in the index, and their packs beside it */
    publish(n: number, entries: [Pack, by: string | null][], pulled: Record<string, string> = {}) {
      for (const [p] of entries) at.packs.set(packFile(p.manifest.id, p.sha256), p.bytes)
      at.index = { n, plugins: entries.map(([p, by]) => entry(p, by)), pulled }
    },
  })
}

export const pack = (manifest: Record<string, unknown> = {}, files: Record<string, string | null> = {}) => packFolder(folder(manifest, files))
