// What the process around a plugin's code (host.ts) and igor say to each other, besides MCP's own tools/list and
// tools/call.
//
// igor asks, and gets `{ value }`:
//   igor/connect                    Account; null: the plugin has no connect()
//   igor/check                      Account, or null
//   igor/disconnect                 null
//   igor/watch    { since }         { since, events }; null: it has no watch()
// The plugin asks, and gets `{ value }`:
//   igor/ask      { step }          the answers
// The plugin tells:
//   igor/working  { title, progress }
//   igor/you      { step }          the owner does something elsewhere; the plugin notices when it's done
//   igor/signed-out                 the service doesn't let the owner in (any more)

/** Code of the error a request ends with when the plugin threw SignedOut. (-32001 is the SDK's own, for a timeout.) */
export const SIGNED_OUT = -32010
