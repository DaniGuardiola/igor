// The way back from Claude's sign-in page. It ends at http://localhost:<port>/callback, where Claude Code listens, but
// inside igor's computer: so igor listens on that port of this machine and hands the answer over, once. A callback
// with another state, or without a code, would end the sign-in there, so those stop here.
import http from 'node:http'

export interface Relay {
  close(): void
}

export interface RelayOptions {
  port: number
  state: string
  /** the code the page came back with; resolves with Claude's own "you're done" page, or null when it didn't work */
  onCode(code: string): Promise<string | null>
  /** the page came back without one (they said no) */
  onRefused(reason: string): void
}

/** null: something else on this machine has the port */
export async function openRelay(o: RelayOptions): Promise<Relay | null> {
  let taken = false
  const answer = (req: http.IncomingMessage, res: http.ServerResponse) => {
    const say = (status: number, text: string) => res.writeHead(status, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', connection: 'close' }).end(page(text))
    const url = URL.canParse(req.url ?? '', 'http://localhost') ? new URL(req.url!, 'http://localhost') : null
    if (req.method !== 'GET' || url?.pathname !== '/callback') return say(404, 'Nothing here.')
    if (url.searchParams.get('state') !== o.state) return say(400, 'This isn’t the sign-in igor is waiting for.')
    const code = url.searchParams.get('code')
    const refused = url.searchParams.get('error')
    if (!code && !refused) return say(400, 'This isn’t the sign-in igor is waiting for.')
    if (taken) return say(200, 'You can go back to igor.')
    taken = true
    if (!code) {
      o.onRefused(refused!)
      return say(200, 'Not signed in. You can go back to igor.')
    }
    o.onCode(code).then(
      (done) => (done ? res.writeHead(302, { location: done, connection: 'close' }).end() : say(200, 'That didn’t work. Go back to igor and try again.')),
      () => say(200, 'That didn’t work. Go back to igor and try again.'),
    )
  }
  // a browser may take localhost for either of them
  const servers: http.Server[] = []
  const close = () => {
    for (const s of servers) s.close()
  }
  for (const host of ['127.0.0.1', '::1']) {
    const server = http.createServer(answer)
    const problem = await new Promise<NodeJS.ErrnoException | null>((resolve) => {
      server.once('error', resolve)
      server.listen(o.port, host, () => resolve(null))
    })
    if (!problem) servers.push(server)
    // (a machine without IPv6 has no ::1)
    else if (host === '127.0.0.1' || problem.code === 'EADDRINUSE') {
      close()
      return null
    }
  }
  return { close }
}

const page = (text: string) =>
  `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><meta name="color-scheme" content="light dark"><title>igor</title><body style="font:17px system-ui;display:grid;place-items:center;min-height:90vh;margin:0 24px">${text}</body></html>`
