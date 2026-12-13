// Speaks like the host of a plugin with code: igor's own requests, a question back, and "signed out".
import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { CallToolRequestSchema, ListToolsRequestSchema, McpError, ResultSchema } from '@modelcontextprotocol/sdk/types.js'
import { z } from 'zod'

const server = new Server({ name: 'plugin', version: '1' }, { capabilities: { tools: {} } })
const on = (method, run) => server.setRequestHandler(z.object({ method: z.literal(method), params: z.any() }), run)
const signedOut = () => {
  throw new McpError(-32010, 'Signed out.')
}

server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: [{ name: 'now', inputSchema: { type: 'object' } }] }))
server.setRequestHandler(CallToolRequestSchema, async () => signedOut())
on('igor/connect', async () => ({ value: await server.request({ method: 'igor/ask', params: { step: { title: 'Which city?' } } }, ResultSchema) }))
on('igor/check', async () => signedOut())
on('igor/watch', () => new Promise(() => {}))
await server.connect(new StdioServerTransport())
