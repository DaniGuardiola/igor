// The real Claude Code (the one the Agent SDK brings) with igor's environment and igor's tools; only the model is a
// stand-in, a server here that says what the test wrote. For what Claude Code does by itself between two steps of a turn.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { after, test } from 'node:test'
import { query } from '@anthropic-ai/claude-agent-sdk'
import type { ToolContext, ToolDef } from '../tools/types'
import { claudeEnv, MCP_SERVER } from './claude'
import { igorSdkServer } from './claude-mcp'

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'igor-claude-silence-'))
after(() => fs.rmSync(home, { recursive: true, force: true }))

type Step = { says?: string; calls?: string }

/** Claude's API: one step after the other, and what it was sent for each */
async function pretendModel(steps: Step[]) {
  const asked: string[] = []
  const server = http.createServer(async (req, res) => {
    let body = ''
    for await (const d of req) body += d
    if (!req.url?.startsWith('/v1/messages') || req.url.includes('count_tokens')) return void res.writeHead(404).end('{}')
    const { messages, model } = JSON.parse(body) as { messages: unknown[]; model: string }
    const n = asked.push(JSON.stringify(messages))
    const { says, calls } = steps[n - 1] ?? { says: 'Again.' }
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    const send = (type: string, data: object) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`)
    const usage = { input_tokens: 10, output_tokens: 5 }
    send('message_start', { message: { id: `msg_${n}`, type: 'message', role: 'assistant', model, content: [], stop_reason: null, stop_sequence: null, usage } })
    let index = 0
    const block = (content_block: object, delta: object) => {
      send('content_block_start', { index, content_block })
      send('content_block_delta', { index, delta })
      send('content_block_stop', { index: index++ })
    }
    if (says) block({ type: 'text', text: '' }, { type: 'text_delta', text: says })
    if (calls) block({ type: 'tool_use', id: `toolu_${n}`, name: `mcp__${MCP_SERVER}__${calls}`, input: {} }, { type: 'input_json_delta', partial_json: '{}' })
    send('message_delta', { delta: { stop_reason: calls ? 'tool_use' : 'end_turn', stop_sequence: null }, usage })
    send('message_stop', {})
    res.end()
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  return { asked, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, close: () => server.close() }
}

const tool = (name: string): ToolDef =>
  ({ name, origin: 'igor', effect: 'write', description: name, inputSchema: { type: 'object', properties: {} }, run: async () => ({ content: [] }) }) as unknown as ToolDef

/** one turn: what the model was asked, and what it said */
async function turn(steps: Step[], o: { isBroken?: true } = {}) {
  const model = await pretendModel(steps)
  const said: string[] = []
  let result = ''
  try {
    const q = query({
      prompt: 'Book us a table, please.',
      options: {
        env: {
          ...claudeEnv(),
          PATH: process.env.PATH!,
          HOME: home,
          CLAUDE_CONFIG_DIR: home,
          ANTHROPIC_API_KEY: 'sk-ant-test',
          ANTHROPIC_BASE_URL: model.url,
          CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
        },
        cwd: home,
        settingSources: [],
        permissionMode: 'dontAsk',
        systemPrompt: 'test',
        model: 'claude-haiku-5-5',
        tools: [],
        allowedTools: [`mcp__${MCP_SERVER}`],
        mcpServers: {
          [MCP_SERVER]: igorSdkServer(
            MCP_SERVER,
            ['hand_over', 'hang_up', 'send_to_user', 'say_in_call', 'react', 'look'].map(tool),
            async () => ({ content: [{ type: 'text', text: o.isBroken ? 'brief is empty.' : 'Now end your turn without writing anything.' }], isError: o.isBroken }),
            () => ({ signal: new AbortController().signal }) as ToolContext,
          ),
        },
      },
    })
    for await (const m of q) {
      if (m.type === 'assistant') for (const b of m.message.content) if (b.type === 'text' && b.text) said.push(b.text)
      if (m.type === 'result') result = m.subtype
    }
  } finally {
    model.close()
  }
  return { asked: model.asked, said, result }
}

test('in a call, one that said it and handed it over, or hung up, can end there: Claude Code doesn’t ask for more words', async () => {
  for (const t of await Promise.all(['hand_over', 'hang_up'].map((calls) => turn([{ says: 'Sure, for how many?', calls }, {}])))) {
    assert.deepEqual(t.said, ['Sure, for how many?'])
    assert.equal(t.asked.length, 2)
    assert.equal(t.result, 'success')
  }
})

test('in the chat, one that told them can end there, or go on', async () => {
  const ended = await Promise.all(['send_to_user', 'say_in_call', 'react'].map((calls) => turn([{ calls }, {}])))
  for (const t of ended) assert.deepEqual([t.said, t.asked.length, t.result], [[], 2, 'success'])
  const on = await turn([{ calls: 'send_to_user' }, { calls: 'look' }, { calls: 'send_to_user' }, {}])
  assert.deepEqual([on.said, on.asked.length, on.result], [[], 4, 'success'])
})

test('… and any other turn that ends without a word is still asked for one, also when nothing was handed over', async () => {
  const [other, broken] = await Promise.all([turn([{ says: 'One moment.', calls: 'look' }, {}]), turn([{ says: 'I’m on it.', calls: 'hand_over' }, {}], { isBroken: true })])
  for (const t of [other, broken]) {
    assert.match(t.asked[2], /no visible output/)
    assert.equal(t.said.at(-1), 'Again.')
  }
})
