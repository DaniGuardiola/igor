import assert from 'node:assert/strict'
import { test } from 'node:test'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { loadLanguage, type Language } from './language'
import { patience, spanishCue } from './hearing'
import { spoken } from './speech'
import { pretendCall } from './testkit'

test('language stays with short replies and changes on clear sentences', { skip: process.platform !== 'darwin' }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'igor-languages-test-'))
  try {
    const file = path.join(dir, 'language.dylib')
    execFileSync('swiftc', ['-emit-library', 'src/server/voice/language.swift', '-o', file])
    const router = loadLanguage(file)
    let lang: Language = 'en'
    for (const [s, expected] of [
      ['OK', 'en'],
      ['Busca una ruta que no pase por el centro.', 'es'],
      ['OK', 'es'],
      ['Alex', 'es'],
      ['12:30', 'es'],
      ['Ya está.', 'es'],
      ['Open the report.', 'en'],
      ['No', 'en'],
    ] as const) {
      lang = router.detect(s, lang)
      assert.equal(lang, expected, s)
    }
    assert.equal(spoken('El 2026-12-31 a las 15:30.', router), 'El treinta y uno de diciembre de dos mil veintiséis a las quince y treinta.')
    assert.equal(spoken('Cuesta 1.250,50 €.', router), 'Cuesta mil doscientos cincuenta coma cinco cero euros.')
    const k = pretendCall()
    const languages: Language[] = []
    const say = k.engine.speak.bind(k.engine)
    Object.assign(k.engine, {
      router,
      speak: (t: string, _signal: AbortSignal, l: Language) => {
        languages.push(l)
        return say(t)
      },
    })
    await k.say('¿Dónde está la estación central?')
    await k.pass(1500)
    assert.match(k.chat.said[0].context ?? '', /Spanish/)
    k.chat.begin()
    k.chat.write('m1', 'Aquí está. The entrance is around the corner.')
    k.chat.over()
    await k.pass(2000)
    assert.deepEqual(languages, ['es', 'en'])
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
test('Spanish controls are whole utterances and trailing conjunctions allow more time', () => {
  assert.equal(spanishCue('Para, por favor.'), 'stop')
  assert.equal(spanishCue('Para mañana.'), null)
  assert.equal(spanishCue('Espera un momento.'), 'wait')
  assert.equal(spanishCue('Hasta luego.'), 'bye')
  assert.equal(spanishCue('Vale.'), 'nod')
  assert.equal(patience('Voy a llamar al', true), 1400)
  assert.equal(patience('Voy a llamar al'), 800)
})
