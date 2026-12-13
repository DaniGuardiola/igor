import { useEffect, useEffectEvent, useRef, useState, type ReactNode } from 'react'
import { Typing } from '@screens/connect/flow'
import { back } from '@ui'
import { Body, Screen, Unsaved } from '@ui/page'
import { X } from '@ui/icons'

/** The steps of connecting something. Left before they're done, it's called off. */
export function ConnectingPage({ stop, children }: { stop: () => void; children: (done: () => void) => ReactNode }) {
  const [typed, setTyped] = useState(false)
  const isDone = useRef(false)
  const left = useEffectEvent(() => isDone.current || stop())
  useEffect(() => () => void left(), [])
  const done = () => {
    isDone.current = true
    back()
  }
  return (
    <Screen leave={{ icon: X, label: 'Close' }}>
      <Body className="pt-[8%]">
        <Typing value={setTyped}>{children(done)}</Typing>
      </Body>
      <Unsaved typed={typed} />
    </Screen>
  )
}
