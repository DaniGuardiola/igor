import assert from 'node:assert/strict'
import { test } from 'node:test'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { languageOf, loadLanguage, type Language } from './language'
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
    assert.deepEqual(
      ['OK', 'Busca una ruta que no pase por el centro.', 'Open the report.'].map((t) => languageOf(router, t)),
      [null, 'es', 'en'],
    )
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

/** tells by a word or two, and notes which voice said what */
function bilingual(o: Parameters<typeof pretendCall>[0] = {}) {
  const k = pretendCall(o)
  const heard: string[] = []
  const say = k.engine.speak.bind(k.engine)
  Object.assign(k.engine, {
    router: { detect: (t: string, last: Language) => (/\b(the|is)\b/i.test(t) ? 'en' : /\b(el|está|dónde)\b/i.test(t) ? 'es' : last), number: String },
    speak: (t: string, _signal: AbortSignal, l: Language = 'en') => {
      heard.push(`${l}: ${t}`)
      return say(t)
    },
  })
  return { ...k, heard }
}

test('what comes from the chat is said in the language of the call, and doesn’t change that', async () => {
  const k = bilingual()
  await k.say('¿Dónde está mi paquete?')
  await k.pass(1500)
  k.chat.begin()
  k.chat.write('m1', 'Voy a mirar dónde está.')
  k.chat.over()
  await k.pass(3000)
  k.chat.tells('The parcel is here.', 'n1')
  await k.pass(4000)
  k.chat.tells('El paquete está aquí. The label is torn.', 'n2')
  await k.pass(6000)
  k.chat.tells('The meeting is at ten.', 'n3', 'schedule')
  await k.pass(4000)
  k.chat.tells('Vale.', 'n4')
  await k.pass(3000)
  assert.deepEqual(k.heard, [
    'es: Voy a mirar dónde está.',
    'es: Tienes un mensaje en el chat.',
    'es: El paquete está aquí.',
    'es: El resto está en el chat.',
    'es: Tienes un mensaje en el chat.',
    'es: Vale.',
  ])
  assert.deepEqual(k.chat.puts, ['n1', 'n2'], 'what was only in the call can be read')
  assert.equal(k.call.spokenIn, 'es')
  await k.say('The door is open')
  await k.pass(1500)
  assert.match(k.chat.said.at(-1)!.context!, /Answer in English/)
  assert.equal(k.call.spokenIn, 'en')
  assert.equal(k.call.isForeign('El paquete está aquí.'), true)
})

test('… and in an English call, what comes in Spanish isn’t said, and the call stays in English', async () => {
  const k = bilingual()
  await k.say('Where is the parcel?')
  await k.pass(1500)
  k.chat.begin()
  k.chat.write('m1', 'The parcel is on its way.')
  k.chat.over()
  await k.pass(4000)
  k.chat.tells('El paquete está aquí.', 'n1')
  await k.pass(4000)
  k.chat.tells('El aviso está puesto.', 'n2', 'schedule')
  await k.pass(4000)
  k.chat.tells('The parcel is here.', 'n3')
  await k.pass(4000)
  assert.deepEqual(k.heard, ['en: The parcel is on its way.', 'en: There’s a message for you in the chat.', 'en: There’s a message for you in the chat.', 'en: The parcel is here.'])
  assert.deepEqual(k.chat.puts, ['n1'])
  assert.equal(k.call.spokenIn, 'en')
  assert.equal(k.call.isForeign('El paquete está aquí.'), true)
})

test('an answer that quotes another language doesn’t change that of the call; why it called sets it', async () => {
  const waiting = [{ id: 'w', role: 'assistant', runId: null, source: 'call', parts: [{ type: 'text', text: 'Hola, el paquete está aquí.' }] }] as never
  const k = bilingual({ waiting })
  await k.pass(4000)
  assert.deepEqual(k.heard, ['es: Hola, el paquete está aquí.'])
  await k.say('¿Dónde está?')
  await k.pass(1500)
  k.chat.begin()
  k.chat.write('m1', 'El título está en inglés. The parcel is here.')
  k.chat.over()
  await k.pass(5000)
  assert.equal(k.heard.at(-1), 'en: The parcel is here.')
  assert.equal(k.call.spokenIn, 'es')
  assert.equal(k.call.isForeign('El título está aquí. The parcel is here.'), true)
  assert.equal(k.call.isForeign('El título está aquí. The parcel is here.', true), false, 'a draft below')
  assert.equal(k.call.isForeign('OK.'), false)
})

test('they speak before the first words are said, in another language: the assistant says those in it', async () => {
  for (const [opening, says, language] of [
    ['Hola, el paquete está aquí.', 'Where is the parcel?', 'English'],
    ['Hi, the parcel is here.', '¿Dónde está el paquete?', 'Spanish'],
    ['Hi, the parcel is here.', 'Where is the parcel?', null],
  ] as const) {
    const waiting = [{ id: 'w', role: 'assistant', runId: null, source: 'call', parts: [{ type: 'text', text: opening }] }] as never
    // the button is down as the call begins
    const k = bilingual({ waiting, hands: 'held' })
    k.call.talk(true)
    await k.say(says)
    k.call.talk(false)
    while (!k.chat.said.length) await k.pass(32)
    const context = k.chat.said[0].context!
    k.chat.begin()
    k.chat.write('m1', 'OK.')
    k.chat.over()
    await k.pass(5000)
    if (language) {
      assert.match(context, new RegExp(`Answer in ${language}`))
      assert.ok(context.includes(`won't by itself`) && context.includes(opening))
      assert.equal(k.heard.length, 1, 'not said as it was')
      assert.deepEqual(k.chat.gaps.w, [[0, Infinity]])
      assert.deepEqual(k.chat.puts, [])
    } else {
      assert.doesNotMatch(context, /won't by itself/)
      assert.equal(k.heard.at(-1), `en: ${opening}`, 'in the same language it comes after the answer, as before')
    }
  }
})

test('with English only, nothing is told apart', async () => {
  const k = pretendCall()
  await k.say('¿Dónde está?')
  await k.pass(1500)
  k.chat.tells('El paquete está aquí.')
  await k.pass(3000)
  assert.deepEqual(k.engine.spoke, ['El paquete está aquí.'])
  assert.deepEqual([k.call.spokenIn, k.call.isForeign('El paquete está aquí.'), k.chat.said[0].context], [null, false, undefined])
})
