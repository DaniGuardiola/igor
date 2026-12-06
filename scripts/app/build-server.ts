// Builds build/igor: everything igor.app carries besides its own Swift code, as one folder that runs on a
// Mac with nothing installed. docs/architecture.md describes it.
//
//   node --import tsx scripts/app/build-server.ts        (or: pnpm app:server)
//
// Try it without the app:
//   IGOR_APP=1 build/igor/bin/node build/igor/server/main.mjs        (IGOR_HOME for another data folder)
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { build as esbuild } from 'esbuild'
import { build as vite } from 'vite'
import { dep, deps, ROOT } from './deps'
import { GO_LICENCES, goLicencesHeader } from './go-licences'
import { type Licence, notices, packageDir, packageLicence } from './licences'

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
 * The server and the `igor` command as plain JavaScript, in a few files: the parts main.ts loads later stay separate, so starting
 * stays quick. The Claude and Codex programs themselves aren't in it: those run inside the computer.
 */
async function server(used: Set<string>) {
  const { metafile } = await esbuild({
    absWorkingDir: ROOT,
    entryPoints: { main: 'src/server/main.ts', cli: 'src/cli/main.ts' },
    outdir: out('server'),
    outExtension: { '.js': '.mjs' },
    bundle: true,
    splitting: true,
    chunkNames: '[name]-[hash]',
    platform: 'node',
    target: 'node24',
    format: 'esm',
    minifySyntax: true,
    legalComments: 'none',
    metafile: true,
    logLevel: 'warning',
    // an optional part of TanStack AI that igor doesn't use
    external: ['@tanstack/ai-persistence'],
    // files that are also scripts (image-hash.ts) are only ever parts of the server here
    define: { 'import.meta.main': 'false' },
    // some bundled packages are CommonJS and expect a require()
    banner: { js: "import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);" },
  })
  for (const o of Object.values(metafile.outputs)) for (const f of Object.keys(o.inputs)) used.add(path.join(ROOT, f))
  // the one file a package reads at run time: Matrix's encryption, which looks for it beside its code
  const wasm = [...used].find((f) => f.includes('/matrix-sdk-crypto-wasm/'))
  if (!wasm) throw new Error("the bundle has no Matrix encryption in it; check this script's copy of its .wasm file")
  const file = 'pkg/matrix_sdk_crypto_wasm_bg.wasm'
  fs.mkdirSync(out('server/pkg'))
  fs.copyFileSync(path.join(packageDir(wasm)!, file), out('server', file))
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
# The igor command, on igor's own Node whatever else is installed.
${FIND_HERE}
unset NODE_OPTIONS NODE_PATH NODE_EXTRA_CA_CERTS IGOR_SERVICE
export IGOR_APP=1 IGOR_RESOURCES="\${here%/bin}"
exec "$here/node" "$IGOR_RESOURCES/server/cli.mjs" "$@"
`

/** npm and npx for igor's Node. Nothing may be written inside the app, so their cache and "global" folder are in igor's home. */
const npmWrapper = (name: string) => `#!/bin/sh
# igor's ${name}, on the Node beside it.
${FIND_HERE}
export IGOR_NPM_HOME="\${IGOR_NPM_HOME:-\${IGOR_HOME:-$HOME/.igor}/cache/npm}"
exec "$here/node" "$here/../lib/node_modules/npm/bin/${name}-cli.js" "$@"
`
const NPMRC = `; igor's own npm. What the person has in ~/.npmrc counts more.
prefix=\${IGOR_NPM_HOME}/global
cache=\${IGOR_NPM_HOME}/cache
update-notifier=false
fund=false
audit=false
`

async function programs(): Promise<Licence[]> {
  const [node, lima, colima, docker] = [await dep('node'), await dep('lima'), await dep('colima'), await dep('docker')]
  const bin = (from: string, name: string) => {
    fs.mkdirSync(out('bin'), { recursive: true })
    fs.copyFileSync(from, out('bin', name))
    fs.chmodSync(out('bin', name), 0o755)
  }
  bin(path.join(node, 'bin/node'), 'node')
  bin(path.join(lima, 'bin/limactl'), 'limactl')
  // a small script around limactl, with which colima runs things in the VM
  bin(path.join(lima, 'bin/lima'), 'lima')
  bin(path.join(colima, 'colima-Darwin-arm64'), 'colima')
  bin(path.join(docker, 'docker'), 'docker')
  // limactl finds its files at ../share/lima: the program it puts in a Linux VM, and the templates, which it
  // won't start without (the rest of Lima is for other guests and other kinds of VM)
  copy(path.join(lima, 'share/lima/templates'), 'share/lima/templates')
  copy(path.join(lima, 'share/lima/lima-guestagent.Linux-aarch64.gz'), 'share/lima/lima-guestagent.Linux-aarch64.gz')

  const npm = path.join(node, 'lib/node_modules/npm')
  copy(npm, 'lib/node_modules/npm')
  for (const part of ['docs', 'man']) fs.rmSync(out('lib/node_modules/npm', part), { recursive: true, force: true })
  write('lib/node_modules/npm/npmrc', NPMRC)
  for (const name of ['npm', 'npx']) write(`bin/${name}`, npmWrapper(name), 0o755)
  write('bin/igor', CLI, 0o755)
  // what connectors' programs find on their PATH: Node, and not the docker in bin/
  fs.mkdirSync(out('node-bin'))
  for (const name of ['node', 'npm', 'npx']) fs.symlinkSync(`../bin/${name}`, out('node-bin', name))

  const go = fs.readFileSync(GO_LICENCES, 'utf8')
  /** the licence a Go project comes with, from go-licences.txt */
  const ofProject = (project: string) => {
    const block = go.split(`\n\n${'-'.repeat(80)}\n\n`).find((b) => b.split('\n\n')[0].split('\n').includes(project))
    if (!block) throw new Error(`${GO_LICENCES} has no licence for ${project}`)
    return block.slice(block.indexOf('\n\n') + 2)
  }
  return [
    // Node's file has the licences of everything in it, npm included
    { name: `Node.js ${deps.node.version}, with npm`, license: 'MIT and others', text: fs.readFileSync(path.join(node, 'LICENSE'), 'utf8').trim() },
    { name: `Lima ${deps.lima.version} (limactl)`, license: 'Apache-2.0', text: ofProject('github.com/lima-vm/lima') },
    { name: `Colima ${deps.colima.version}`, license: 'MIT', text: ofProject('github.com/abiosoft/colima') },
    { name: `Docker CLI ${deps.docker.version}`, license: 'Apache-2.0', text: ofProject('github.com/docker/cli') },
  ]
}

async function main() {
  if (!fs.readFileSync(GO_LICENCES, 'utf8').startsWith(goLicencesHeader())) throw new Error('go-licences.txt is for other versions: run `node --import tsx scripts/app/go-licences.ts`')
  fs.rmSync(OUT, { recursive: true, force: true })
  fs.mkdirSync(OUT, { recursive: true })

  const used = new Set<string>()
  await server(used)
  await web(used)
  const bundled = await programs()

  copy(path.join(ROOT, 'prompts'), 'prompts')
  // with its Dockerfile: the image's name is a hash of these files
  copy(path.join(ROOT, 'computer'), 'computer')
  for (const helper of ['pass-helper', 'findhub-helper']) copy(path.join(ROOT, 'src/server/connectors', helper), `connectors/${helper}`)

  copy(path.join(ROOT, 'LICENSE'), 'LICENSE')
  // Tailwind's stylesheet and the fonts end up in the CSS, which has no list of modules
  const packages = new Set([...used].map(packageDir).filter((d) => d !== null))
  for (const name of ['tailwindcss', '@fontsource-variable/inter', '@fontsource-variable/geist-mono', '@xterm/xterm']) packages.add(fs.realpathSync(path.join(ROOT, 'node_modules', name)))
  const licences = [...new Map([...packages].map(packageLicence).map((l) => [l.name, l])).values()].sort((a, b) => a.name.localeCompare(b.name, 'en'))
  write('THIRD-PARTY-NOTICES', notices(licences, bundled, fs.readFileSync(GO_LICENCES, 'utf8')))

  const { version } = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'))
  // the build number only ever goes up, which is how an update knows it is newer
  write('version.json', `${JSON.stringify({ version, build: Number(process.env.IGOR_BUILD_NUMBER) || Number(git('rev-list', '--count', 'HEAD')), commit: git('rev-parse', '--short=12', 'HEAD') }, null, 2)}\n`)

  // proof that the parts fit: each program runs from where it is now (with a home to throw away: colima makes a folder in it)
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'igor-build-'))
  const says = (...cmd: string[]) => execFileSync(out('bin', cmd[0]), cmd.slice(1), { encoding: 'utf8', env: { PATH: '/usr/bin:/bin', HOME: home } }).split('\n')[0]
  console.log([says('node', '--version'), `npm ${says('npm', '--version')}`, says('limactl', '--version'), says('colima', 'version'), says('docker', '--version'), says('igor', 'version')].join(', '))
  // what colima asks it first; needs its templates
  says('limactl', 'info')
  fs.rmSync(home, { recursive: true, force: true })
  console.log(`${path.relative(process.cwd(), OUT)}: ${execFileSync('/usr/bin/du', ['-sh', OUT], { encoding: 'utf8' }).split('\t')[0].trim()}, ${licences.length} npm packages`)
}

if (import.meta.main) await main()
