// proton-pass-community-mcp (GPL-3.0-or-later), built from source: 2.0.0 isn't published to npm, so this is the upstream
// commit igor was tested with (the build matches the package igor used to ship byte for byte).
import fs from 'node:fs'
import path from 'node:path'
import { clearMarker, readMarker, step, writeMarker, type Download, type Runner } from '@server/connectors/install'
import { BUN_FLAGS } from '../../src/service/install'

export const PASS_MCP = {
  name: 'proton-pass-community-mcp',
  repo: 'hesreallyhim/proton-pass-community-mcp',
  commit: 'de1bb7ba4a20dc9495bfd6dc7f5bf987cd49cab1',
  tree: '6b9385fb708ee04c864bb743b8ddf771fa827e98',
  version: '2.0.0',
}

export interface PassLayout {
  /** ~/.igor/connectors/pass/runtime */
  runtime: string
}

/** The folder of the MCP package to launch (it has dist/server.js), or null when it needs setting up. */
export function passPackage(l: PassLayout): string | null {
  const src = path.join(l.runtime, 'src')
  return readMarker(l.runtime).source === PASS_MCP.commit && fs.existsSync(path.join(src, 'dist', 'server.js')) ? src : null
}

/** Download the pinned commit, install its locked dependencies without running their scripts, build it, drop the build tools. */
export async function installPass(l: PassLayout, opts: { run: Runner; download: Download; bun: string; progress: (part: number) => void; signal?: AbortSignal }) {
  const { run, bun, progress, signal } = opts
  const src = path.join(l.runtime, 'src')
  clearMarker(l.runtime, 'source')
  await opts.download(PASS_MCP, src, signal)
  progress(0.3)
  // exactly the versions in its package-lock.json, checked against the hashes there
  const install = ['install', '--config=/dev/null', '--frozen-lockfile', '--ignore-scripts', '--no-progress', '--no-summary']
  await step(run, 'Installing its packages', bun, install, { cwd: src, timeoutMs: 600_000, signal })
  progress(0.6)
  await step(run, 'Building it', bun, [...BUN_FLAGS, path.join('node_modules', 'typescript', 'bin', 'tsc'), '-p', 'tsconfig.json'], { cwd: src, timeoutMs: 300_000, signal })
  progress(0.9)
  // again without the build tools: Bun has no "only remove those", and everything is in its cache by now
  fs.rmSync(path.join(src, 'node_modules'), { recursive: true, force: true })
  await step(run, 'Tidying up', bun, [...install, '--production'], { cwd: src, timeoutMs: 300_000, signal })
  if (!fs.existsSync(path.join(src, 'dist', 'server.js'))) throw new Error('The build finished but its server file is missing.')
  writeMarker(l.runtime, { source: PASS_MCP.commit })
}
