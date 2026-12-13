// Server-sent events as they come off a connection (written by src/server/http/sse.ts). igor's data is always JSON.

export interface ServerEvent {
  /** 'message', or the name it was sent with: 'ready', 'reset', 'ping' */
  event: string
  data: unknown
}

/** The events of a response, until it ends. Who stops listening ends the response, too. */
export async function* readEvents(body: ReadableStream<Uint8Array>): AsyncGenerator<ServerEvent> {
  const reader = body.getReader()
  const text = new TextDecoder()
  let buffer = ''
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) return
      buffer += text.decode(value, { stream: true })
      // an empty line ends an event; anything on its way from igor may have changed the line ends
      for (let end = /\r\n\r\n|\n\n|\r\r/.exec(buffer); end; end = /\r\n\r\n|\n\n|\r\r/.exec(buffer)) {
        const event = parse(buffer.slice(0, end.index))
        buffer = buffer.slice(end.index + end[0].length)
        if (event) yield event
      }
    }
  } finally {
    void reader.cancel().catch(() => {})
  }
}

function parse(frame: string): ServerEvent | null {
  let event = 'message'
  const data: string[] = []
  for (const line of frame.split(/\r\n|\n|\r/)) {
    if (line.startsWith('event:')) event = line.slice(6).trim()
    else if (line.startsWith('data:')) data.push(line.slice(5).replace(/^ /, ''))
  }
  if (!data.length) return null
  try {
    return { event, data: JSON.parse(data.join('\n')) }
  } catch {
    return null
  }
}
