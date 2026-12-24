#!/usr/bin/env node
// Stands in for the Claude Code process igor asks for its models (no turn): it answers the SDK's `initialize` with the
// models in $FAKE_CLAUDE/models (none without it), and only once $FAKE_CLAUDE/hold is gone. Its pid goes to
// $FAKE_CLAUDE/probes; a message for the model, which it must never get, to $FAKE_CLAUDE/prompted.
import fs from 'node:fs'
import path from 'node:path'
import readline from 'node:readline'
const dir = process.argv[2]
const at = (name) => path.join(dir, name)
fs.appendFileSync(at('probes'), `${process.pid}\n`)
const say = (m) => console.log(JSON.stringify(m))
const answer = (request_id, response) => say({ type: 'control_response', response: { subtype: 'success', request_id, response } })
for await (const line of readline.createInterface({ input: process.stdin })) {
  const m = JSON.parse(line)
  if (m.type === 'user') fs.appendFileSync(at('prompted'), line + '\n')
  if (m.type !== 'control_request') continue
  if (m.request?.subtype !== 'initialize') {
    answer(m.request_id, {})
    continue
  }
  while (fs.existsSync(at('hold'))) await new Promise((r) => setTimeout(r, 20))
  const models = fs.existsSync(at('models')) ? JSON.parse(fs.readFileSync(at('models'), 'utf8')) : []
  answer(m.request_id, { commands: [], agents: [], models, settings_applied: true })
}
