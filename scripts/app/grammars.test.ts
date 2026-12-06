import assert from 'node:assert/strict'
import { test } from 'node:test'
import { grammarLicences, licencesOfGrammars, readNotice } from './grammars'

const rule = '='.repeat(60)
const notice = readNotice(`Words\n${rule}\nFiles:   a.json, b.json\nLicense: x\nSPDX:    MIT\n${'-'.repeat(60)}\nthe text\n${rule}\nFiles:   gpl.json\n${'-'.repeat(60)}\nGNU\n`)
const source = (name: string, license?: string, repo = 'x/y') => ({ name, license, source: `https://github.com/${repo}/blob/1/${name}` })

test("every grammar's own licence is in the notices", () => {
  const got = grammarLicences(['a', 'b', 'yaml'], [source('a', 'MIT'), source('b', 'MIT'), source('yaml', undefined, 'textmate/yaml.tmbundle')], notice)
  assert.deepEqual(
    got.map((l) => [l.name, l.license, l.text.slice(0, 8)]),
    [
      ['a, from https://github.com/x/y', 'MIT', 'the text'],
      ['b, from https://github.com/x/y', 'MIT', 'the text'],
      ['yaml, from https://github.com/textmate/yaml.tmbundle', "TextMate bundle's licence", 'Permissi'],
    ],
  )
})

test('one under a GNU licence, or one nobody knows, stops the build', () => {
  for (const license of ['GPL-3.0', 'GNU', 'NOASSERTION', undefined]) assert.throws(() => grammarLicences(['gpl'], [source('gpl', license)], notice), /can't include.*gpl/, String(license))
  assert.throws(() => grammarLicences(['nothing'], [], notice), /nothing \(licence unknown\)/)
})

test("Shiki's own files: what is and isn't allowed", async () => {
  const files = (...langs: string[]) => [...langs.map((l) => `/r/node_modules/@shikijs/langs/dist/${l}.mjs`), '/r/node_modules/@shikijs/themes/dist/github-dark.mjs']
  assert.equal((await licencesOfGrammars(files('python', 'cpp', 'cpp-macro'))).length, 4)
  for (const lang of ['ada', 'gnuplot', 'nginx', 'org', 'racket', 'ahk2']) await assert.rejects(licencesOfGrammars(files('python', lang)), new RegExp(lang))
})
