// Writes THIRD-PARTY-NOTICES into the app that Gradle is about to build (apk.sh): the licence of every npm package it can have
// something of, and of every Android library in it.
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { allowed, packageLicence, type Licence } from '../../scripts/app/licences'

const MOBILE = path.resolve(import.meta.dirname, '..')
const RULE = `\n\n${'-'.repeat(80)}\n\n`

/** what package.json asks for, and what that asks for */
function npmPackages(): Licence[] {
  const dirs = new Set<string>()
  const add = (from: string) => {
    const { dependencies = {} } = JSON.parse(fs.readFileSync(path.join(from, 'package.json'), 'utf8')) as { dependencies?: Record<string, string> }
    for (const name of Object.keys(dependencies)) {
      let at = from
      while (!fs.existsSync(path.join(at, 'node_modules', name, 'package.json'))) {
        if (at === MOBILE) throw new Error(`${name}, which ${from} needs, isn't installed`)
        at = path.dirname(at)
      }
      const dir = fs.realpathSync(path.join(at, 'node_modules', name))
      if (dirs.has(dir)) continue
      dirs.add(dir)
      add(dir)
    }
  }
  add(MOBILE)
  return [...dirs].sort().map(packageLicence)
}

/** the libraries in the app, as "group:name:version" */
function androidLibraries(): string[] {
  const tree = execFileSync('./gradlew', ['-q', ':app:dependencies', '--configuration', 'releaseRuntimeClasspath'], { cwd: path.join(MOBILE, 'android'), encoding: 'utf8' })
  const found = new Map<string, string>()
  for (const [, group, name, asked, used] of tree.matchAll(/[\\+]--- ([\w.-]+):([\w.-]+)(?::([^\s{]+))?(?: -> ([^\s:]+)(?=\s|$))?/g)) if (asked || used) found.set(`${group}:${name}`, (used ?? asked)!)
  return [...found].map(([library, version]) => `${library}:${version}`).sort()
}

const CACHE = path.join(process.env.GRADLE_USER_HOME ?? path.join(os.homedir(), '.gradle'), 'caches/modules-2/files-2.1')
const tag = (xml: string, name: string) => new RegExp(`<${name}>\\s*([^<]*?)\\s*</${name}>`).exec(xml)?.[1]

/** null: one of the npm packages, built along with the app */
function libraryLicence(library: string): string | null {
  const dir = path.join(CACHE, ...library.split(':'))
  if (!fs.existsSync(dir)) return null
  const pom = fs.globSync(`${dir}/*/*.pom`)[0]
  const xml = pom ? fs.readFileSync(pom, 'utf8') : ''
  const licences = [...xml.matchAll(/<license>[\s\S]*?<\/license>/g)].map(([l]) => `${tag(l, 'name')}, ${tag(l, 'url')}`)
  if (licences.length) return licences.join(' or ')
  const parent = /<parent>[\s\S]*?<\/parent>/.exec(xml)?.[0]
  const above = parent && libraryLicence(['groupId', 'artifactId', 'version'].map((t) => tag(parent, t)).join(':'))
  if (!above) throw new Error(`${library} doesn't say what its licence is`)
  return above
}

const packages = npmPackages()
const refused = packages.filter((p) => !allowed(p.license))
if (refused.length) throw new Error(`The app can't include: ${refused.map((p) => `${p.name} (${p.license || 'no licence'})`).join(', ')}`)
const byText = Map.groupBy(packages, (p) => p.text)
const byLicence = Map.groupBy(androidLibraries(), libraryLicence)
byLicence.delete(null)

const apache = packages.find((p) => p.text.includes('TERMS AND CONDITIONS FOR USE, REPRODUCTION, AND DISTRIBUTION'))!.text
const out = path.join(MOBILE, 'android/app/src/main/assets/THIRD-PARTY-NOTICES')
fs.mkdirSync(path.dirname(out), { recursive: true })
fs.writeFileSync(
  out,
  [
    "igor is released under the MIT licence. Its app for Android also contains other people's work, under the licences below: first the Android libraries, then the JavaScript packages and what they bring along for Android.",
    ...[...byLicence].map(([licence, libraries]) => `${libraries.join('\n')}\n\n${licence}`),
    apache,
    ...[...byText.values()].map((ps) => `${ps.map((p) => `${p.name} (${p.license})`).join('\n')}\n\n${ps[0]!.text}`),
  ].join(RULE) + '\n',
)
console.log(`Wrote the licences of ${packages.length} packages and ${[...byLicence.values()].flat().length} Android libraries.`)
