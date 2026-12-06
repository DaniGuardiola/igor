// Tiny stdio MCP server for mcp-client tests.
import { spawn } from 'node:child_process'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { z } from 'zod'

const server = new McpServer({ name: 'fixture', version: '1.0.0' })
const text = (t) => ({ content: [{ type: 'text', text: String(t) }] })
server.registerTool('echo', { description: 'Echo text back.', inputSchema: { text: z.string() }, annotations: { readOnlyHint: true } }, async ({ text: t }) => text(`echo: ${t}`))
server.registerTool('slow', { description: 'Wait ms.', inputSchema: { ms: z.number() } }, async ({ ms }) => {
  await new Promise((r) => setTimeout(r, ms))
  return text('slow done')
})
server.registerTool('crash', { description: 'Exit the process.' }, async () => process.exit(3))
server.registerTool('fail', { description: 'Return an error result.' }, async () => ({ isError: true, content: [{ type: 'text', text: 'it failed' }] }))
server.registerTool(
  'ask',
  { description: 'Ask for approval via elicitation.', inputSchema: { tag: z.boolean().optional(), delayMs: z.number().optional() }, annotations: { destructiveHint: true } },
  async ({ tag, delayMs }, extra) => {
    if (delayMs) await new Promise((r) => setTimeout(r, delayMs))
    // tag: echo igor's call token like pass-helper/pass.mjs does, so the client can attribute it
    const call = extra?._meta?.['igor/call']
    const r = await server.server.elicitInput(
      {
        mode: 'form',
        message: 'Approve deleting X?',
        requestedSchema: { type: 'object', properties: { decision: { type: 'string', enum: ['Allow once', 'Deny'] } }, required: ['decision'] },
        ...(tag && call ? { _meta: { 'igor/call': call } } : {}),
      },
      { timeout: 60_000 },
    )
    return text(`${r.action}:${r.content?.decision ?? ''}`)
  },
)
server.registerTool('grandchild', { description: 'Spawn a long-lived grandchild and return its pid.' }, async () => {
  const c = spawn('sleep', ['1000'], { stdio: 'ignore' })
  return text(c.pid)
})
process.stderr.write('fixture ready\n')
await server.connect(new StdioServerTransport())
