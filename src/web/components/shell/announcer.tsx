import { useEffect, useRef, useState } from 'react'
import { useAssistants } from '@client/attention'
import { currentCall } from '@client/call'

const ASKS = { approval: 'needs your OK', hands: 'needs your hands' }

/** What a screen reader says, whatever page is open: an answer once it's all there, and what somebody waits for. */
export function Announcer() {
  const all = useAssistants()
  const heard = useRef(new Map<string, { at: string; asks: string | null }>())
  const [said, setSaid] = useState({ n: 0, text: '' })
  useEffect(() => {
    const news = all.flatMap(({ agent, thread, status, asks }) => {
      if (!thread) return []
      const was = heard.current.get(agent.id)
      const last = thread.last?.role === 'assistant' ? thread.last : null
      heard.current.set(agent.id, { at: last?.at ?? was?.at ?? '', asks })
      return [
        // in a call they hear it
        was && last && last.at > was.at && currentCall()?.threadId !== agent.mainThreadId ? `${agent.name}: ${last.text}` : '',
        asks && asks !== was?.asks && (status === 'approval' || status === 'hands') ? `${agent.name} ${ASKS[status]}: ${asks}` : '',
      ].filter(Boolean)
    })
    if (news.length) setSaid(({ n }) => ({ n: n + 1, text: news.join('. ') }))
  }, [all])
  return (
    <div aria-live="polite" className="sr-only">
      <p key={said.n}>{said.text}</p>
    </div>
  )
}
