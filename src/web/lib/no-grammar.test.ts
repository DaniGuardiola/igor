import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createHighlighterCore } from 'shiki/core'
import { createJavaScriptRegexEngine } from 'shiki/engine/javascript'
import cpp from 'shiki/langs/cpp.mjs'
import dark from 'shiki/themes/github-dark.mjs'
import noGrammar from './no-grammar'

test('C++ has colours without GLSL', async () => {
  const langs = [...cpp.filter((l) => l.name !== 'glsl'), ...noGrammar]
  const highlighter = await createHighlighterCore({ langs, themes: [dark], engine: createJavaScriptRegexEngine({ forgiving: true }) })
  const colours = highlighter.codeToTokensBase('int main() { return 0; }', { lang: 'cpp', theme: 'github-dark' }).flatMap((line) => line.map((t) => t.color))
  assert.ok(new Set(colours).size > 2)
})
