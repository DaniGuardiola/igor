// Proton Pass MCP server (stdio): the community MCP over the official `pass-cli`, with igor's
// write policy in front of the CLI runner. Guarded operations ask for approval through MCP
// elicitation; igor's MCP client turns that into an igor approval (deny when it can't ask).
// Env: PASS_CLI_BIN (absolute path of pass-cli); PASS_MCP_DIR (the proton-pass-community-mcp
// package that igor downloaded and built when it was connected; it isn't shipped with igor);
// PASS_OVER (how pass-cli says the sign-in is over) and PASS_SIGNED_OUT (what assistants hear then);
// and everything pass-cli needs to use igor's own sign-in (../index.ts).
process.env.ALLOW_WRITE = '1'
process.argv = process.argv.slice(0, 2)
const { pathToFileURL } = await import('node:url')
const { join } = await import('node:path')
if (!process.env.PASS_MCP_DIR) throw new Error('PASS_MCP_DIR is not set')
const { createServer, startServer, runPassCli } = await import(pathToFileURL(join(process.env.PASS_MCP_DIR, 'dist', 'server.js')).href)
const { guardedRunner } = await import('./write-policy.mjs')
const { AsyncLocalStorage } = await import('node:async_hooks')
const { plainRunner } = await import('./signed-out.mjs')
// igor tags each tools/call with `_meta["igor/call"]`; echo it on the elicitation so igor puts
// the approval on the call that asked (several agents share this one server)
const CALL_META_KEY = 'igor/call'
const currentCall = new AsyncLocalStorage()
const server = createServer({
  // approvals can take up to 30 min (igor's approval timeout); don't let the request expire first
  runPassCli: guardedRunner(plainRunner(runPassCli, process.env.PASS_OVER, process.env.PASS_SIGNED_OUT), (request) => {
    const call = currentCall.getStore()
    return server.server.elicitInput(call ? { ...request, _meta: { ...request._meta, [CALL_META_KEY]: call } } : request, { timeout: 31 * 60_000 })
  }),
})
// The SDK has no hook for this, so wrap the registered tools/call handler (private map; if it
// changes, elicitations simply go untagged and igor attributes them only when unambiguous).
const handlers = server.server._requestHandlers
const callTool = handlers?.get?.('tools/call')
if (callTool) {
  handlers.set('tools/call', (request, extra) => {
    const call = request?.params?._meta?.[CALL_META_KEY]
    return typeof call === 'string' ? currentCall.run(call, () => callTool(request, extra)) : callTool(request, extra)
  })
} else process.stderr.write('pass: could not tag elicitations with the igor call id\n')
await startServer({ server })
