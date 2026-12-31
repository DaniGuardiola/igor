// Builds build/igor: everything igor.app carries besides its own Swift code, as one folder that runs on a
// Mac with nothing installed. docs/architecture.md describes it.
//
//   bun app:server
//
// Try it without the app:
//   IGOR_HOME=/tmp/x build/igor/bin/igor start        (any folder but ~/.igor, if you use igor)
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { build as vite } from 'vite'
import { BUN_FLAGS } from '../../src/service/install'
import { BUN_LICENCES, bunLicencesHeader } from './bun-licences'
import { CRYPTO_LICENCES, cryptoLicencesHeader } from './crypto-licences'
import { dep, deps, ROOT } from './deps'
import { licencesOfGrammars } from './grammars'
import { GO_LICENCES, goLicencesHeader } from './go-licences'
import { type Licence, notices, packageDir, packageLicence } from './licences'
import { commits, official, writeIndex } from '../plugins'

const OUT = path.join(ROOT, 'build', 'igor')
const out = (...p: string[]) => path.join(OUT, ...p)

const git = (...args: string[]) => execFileSync('git', args, { cwd: ROOT, encoding: 'utf8' }).trim()

function write(file: string, text: string, mode = 0o644) {
  fs.mkdirSync(path.dirname(out(file)), { recursive: true })
  fs.writeFileSync(out(file), text, { mode })
}

/** copies files, not what Finder leaves between them */
function copy(from: string, to: string) {
  fs.cpSync(from, out(to), { recursive: true, verbatimSymlinks: true, preserveTimestamps: true, filter: (f) => path.basename(f) !== '.DS_Store' && path.basename(f) !== '__pycache__' })
}

/**
 * The server and the `igor` command as plain JavaScript, in a few files: what either loads later stays
 * separate, so starting stays quick. The Claude and Codex programs themselves aren't in it: those run inside
 * the computer.
 */
async function server(used: Set<string>) {
  const { metafile } = await Bun.build({
    root: path.join(ROOT, 'src'),
    entrypoints: [path.join(ROOT, 'src/server/main.ts'), path.join(ROOT, 'src/cli/main.ts')],
    outdir: out('server'),
    naming: { entry: '[dir].mjs', chunk: '[name]-[hash].mjs' },
    target: 'bun',
    format: 'esm',
    splitting: true,
    minify: { syntax: true, whitespace: false, identifiers: false },
    metafile: true,
    // an optional part of TanStack AI that igor doesn't use
    external: ['@tanstack/ai-persistence'],
    // files that are also scripts (image-hash.ts) are only parts of the server here, and no package has a folder of
    // its own any more: Bun would write in the one it had on this machine
    define: { 'import.meta.main': 'false', __dirname: '"."', __filename: '"."' },
  })
  fs.renameSync(out('server/server.mjs'), out('server/main.mjs'))
  bundled('server', metafile!, used)
  // the one file a package reads at run time: Matrix's encryption, which looks for it beside its code
  const wasm = [...used].find((f) => f.includes('/matrix-sdk-crypto-wasm/'))
  if (!wasm) throw new Error("the bundle has no Matrix encryption in it; check this script's copy of its .wasm file")
  const file = 'pkg/matrix_sdk_crypto_wasm_bg.wasm'
  fs.mkdirSync(out('server/pkg'))
  fs.copyFileSync(path.join(packageDir(wasm)!, file), out('server', file))
}

/** notes what ended up in a bundle, which can't have this machine's paths in it */
function bundled(folder: string, { outputs }: Bun.BuildMetafile, used: Set<string>) {
  for (const o of Object.values(outputs)) for (const [f, { bytesInOutput }] of Object.entries(o.inputs)) if (bytesInOutput > 0) used.add(path.resolve(ROOT, f))
  for (const f of fs.readdirSync(out(folder))) if (fs.readFileSync(out(folder, f), 'utf8').includes(ROOT)) throw new Error(`${f} has this machine's paths in it`)
}

/**
 * What runs a plugin's code, in a folder of its own: its sandbox can read all that's in there. And the plugins that come with igor:
 * the list as it is at this commit, and the packs.
 */
async function plugins(used: Set<string>) {
  const { metafile } = await Bun.build({
    root: path.join(ROOT, 'src/plugin'),
    entrypoints: [path.join(ROOT, 'src/plugin/host.ts')],
    outdir: out('plugin-host'),
    naming: { entry: 'host.mjs' },
    target: 'bun',
    format: 'esm',
    minify: { syntax: true, whitespace: false, identifiers: false },
    metafile: true,
  })
  bundled('plugin-host', metafile!, used)
  copy(path.join(ROOT, 'src/plugin/sandbox.sb'), 'plugin-host/sandbox.sb')

  const ours = official((id, why) => {
    throw new Error(`plugins/${id}: ${why}`)
  })
  writeIndex(
    out('plugins'),
    { n: commits(), plugins: ours.map((p) => p.entry), pulled: {} },
    ours.map((p) => p.pack),
  )
}

async function web(used: Set<string>) {
  await vite({
    root: ROOT,
    logLevel: 'warn',
    build: { outDir: out('dist/web'), emptyOutDir: true },
    plugins: [
      {
        name: 'igor-licences',
        generateBundle: (_, bundle) => {
          for (const c of Object.values(bundle)) if (c.type === 'chunk') for (const id of c.moduleIds) used.add(id.split('?')[0])
        },
      },
    ],
  })
}

/** a script in bin/ that also works through a link to it: $here is the real folder */
const FIND_HERE = `self=$0
while [ -L "$self" ]; do
  to=$(/usr/bin/readlink "$self")
  case $to in /*) self=$to ;; *) self=$(/usr/bin/dirname "$self")/$to ;; esac
done
here=$(cd "$(/usr/bin/dirname "$self")" && pwd -P)`

const CLI = `#!/bin/sh
# The igor command, on igor's own Bun whatever else is installed, and whatever is in the folder it is run in.
${FIND_HERE}
unset BUN_OPTIONS NODE_OPTIONS NODE_PATH NODE_EXTRA_CA_CERTS NODE_TLS_REJECT_UNAUTHORIZED IGOR_SERVICE
export IGOR_APP=1 IGOR_RESOURCES="\${here%/bin}" DO_NOT_TRACK=1 BUN_RUNTIME_TRANSPILER_CACHE_PATH=0
exec "$here/bun" ${BUN_FLAGS.join(' ')} "$IGOR_RESOURCES/server/cli.mjs" "$@"
`

async function programs(): Promise<Licence[]> {
  const [bun, lima, colima, docker] = [await dep('bun'), await dep('lima'), await dep('colima'), await dep('docker')]
  const bin = (from: string, name: string) => {
    fs.mkdirSync(out('bin'), { recursive: true })
    fs.copyFileSync(from, out('bin', name))
    fs.chmodSync(out('bin', name), 0o755)
  }
  bin(path.join(bun, 'bun'), 'bun')
  bin(path.join(lima, 'bin/limactl'), 'limactl')
  // a small script around limactl, with which colima runs things in the VM
  bin(path.join(lima, 'bin/lima'), 'lima')
  bin(path.join(colima, 'colima-Darwin-arm64'), 'colima')
  bin(path.join(docker, 'docker'), 'docker')
  // limactl finds its files at ../share/lima: the program it puts in a Linux VM, and the templates, which it
  // won't start without (the rest of Lima is for other guests and other kinds of VM)
  copy(path.join(lima, 'share/lima/templates'), 'share/lima/templates')
  copy(path.join(lima, 'share/lima/lima-guestagent.Linux-aarch64.gz'), 'share/lima/lima-guestagent.Linux-aarch64.gz')

  write('bin/igor', CLI, 0o755)

  const go = fs.readFileSync(GO_LICENCES, 'utf8')
  /** the licence a Go project comes with, from go-licences.txt */
  const ofProject = (project: string) => {
    const block = go.split(`\n\n${'-'.repeat(80)}\n\n`).find((b) => b.split('\n\n')[0].split('\n').includes(project))
    if (!block) throw new Error(`${GO_LICENCES} has no licence for ${project}`)
    return block.slice(block.indexOf('\n\n') + 2)
  }
  return [
    { name: `Bun ${deps.bun.version}`, license: 'MIT; with parts of WebKit under the LGPL and other libraries', text: fs.readFileSync(BUN_LICENCES, 'utf8').trim() },
    { name: `Lima ${deps.lima.version} (limactl)`, license: 'Apache-2.0', text: ofProject('github.com/lima-vm/lima') },
    { name: `Colima ${deps.colima.version}`, license: 'MIT', text: ofProject('github.com/abiosoft/colima') },
    { name: `Docker CLI ${deps.docker.version}`, license: 'Apache-2.0', text: ofProject('github.com/docker/cli') },
  ]
}

async function main() {
  if (!fs.readFileSync(GO_LICENCES, 'utf8').startsWith(goLicencesHeader())) throw new Error('go-licences.txt is for other versions: run `bun scripts/app/go-licences.ts`')
  if (!fs.readFileSync(BUN_LICENCES, 'utf8').startsWith(bunLicencesHeader())) throw new Error('bun-licences.txt is for another version: run `bun scripts/app/bun-licences.ts`')
  if (!fs.readFileSync(CRYPTO_LICENCES, 'utf8').startsWith(cryptoLicencesHeader())) throw new Error('crypto-licences.txt is for another version: run `bun scripts/app/crypto-licences.ts`')
  fs.rmSync(OUT, { recursive: true, force: true })
  fs.mkdirSync(OUT, { recursive: true })

  const used = new Set<string>()
  await server(used)
  await plugins(used)
  await web(used)
  const tools = await programs()

  copy(path.join(ROOT, 'prompts'), 'prompts')
  // with its Dockerfile: the image's name is a hash of these files
  copy(path.join(ROOT, 'computer'), 'computer')
  copy(path.join(ROOT, 'src/server/connectors/node-bin'), 'connectors/node-bin')
  copy(path.join(ROOT, 'src/server/voice/ear.mjs'), 'voice/ear.mjs')
  execFileSync('swiftc', ['-O', '-emit-library', '-target', 'arm64-apple-macosx13.5', path.join(ROOT, 'src/server/voice/language.swift'), '-o', out('voice/language.dylib')])
  // what built-in plugins run as a process of its own
  for (const helper of ['plugins/pass/pass-helper', 'plugins/findhub/findhub-helper']) copy(path.join(ROOT, helper), helper)

  copy(path.join(ROOT, 'LICENSE'), 'LICENSE')
  // Tailwind's stylesheet and the fonts end up in the CSS, which has no list of modules
  const packages = new Set([...used].map(packageDir).filter((d) => d !== null))
  for (const name of ['tailwindcss', '@fontsource-variable/inter', '@fontsource-variable/geist-mono', '@xterm/xterm']) packages.add(fs.realpathSync(path.join(ROOT, 'node_modules', name)))
  const licences = [...new Map([...packages].map(packageLicence).map((l) => [l.name, l])).values()].sort((a, b) => a.name.localeCompare(b.name, 'en'))
  const grammars = await licencesOfGrammars(used)
  write(
    'THIRD-PARTY-NOTICES',
    notices(
      [...licences, ...grammars],
      tools,
      [GO_LICENCES, CRYPTO_LICENCES].map((f) => fs.readFileSync(f, 'utf8')),
    ),
  )

  const { version } = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'))
  // the build number only ever goes up, which is how an update knows it is newer
  write(
    'version.json',
    `${JSON.stringify({ version, build: Number(process.env.IGOR_BUILD_NUMBER) || Number(git('rev-list', '--count', 'HEAD')), commit: git('rev-parse', '--short=12', 'HEAD') }, null, 2)}\n`,
  )

  // proof that the parts fit: each program runs from where it is now (with a home to throw away: colima makes a folder in it)
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'igor-build-'))
  const says = (...cmd: string[]) => execFileSync(out('bin', cmd[0]), cmd.slice(1), { encoding: 'utf8', env: { PATH: '/usr/bin:/bin', HOME: home } }).split('\n')[0]
  console.log([`Bun ${says('bun', '--version')}`, says('limactl', '--version'), says('colima', 'version'), says('docker', '--version'), says('igor', 'version')].join(', '))
  // what colima asks it first; needs its templates
  says('limactl', 'info')
  fs.rmSync(home, { recursive: true, force: true })
  console.log(`${path.relative(process.cwd(), OUT)}: ${execFileSync('/usr/bin/du', ['-sh', OUT], { encoding: 'utf8' }).split('\t')[0].trim()}, ${licences.length} npm packages`)
}

if (import.meta.main) await main()
