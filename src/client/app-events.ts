// Subscribes to GET /api/events and refreshes the queries each change touches.
import { useEffect } from 'react'
import type { QueryClient } from '@tanstack/react-query'
import type { Agent } from '@shared/types'
import type { AppEvent } from './api'
import { backAgain, setConnection } from './connection'
import { keys } from './queries'
import { openStream, type Stream, type StreamOptions } from './stream'

export function invalidateFor(qc: QueryClient, ev: AppEvent) {
  const inv = (queryKey: readonly unknown[]) => void qc.invalidateQueries({ queryKey })
  switch (ev.type) {
    case 'agents.changed':
      inv(keys.agents)
      inv(['agent'])
      inv(['avatars'])
      inv(keys.matrixAccounts)
      inv(keys.matrixSetup)
      break
    case 'thread.changed':
      inv(keys.thread(ev.threadId))
      // their chat says how many of the others are going
      for (const a of qc.getQueryData<Agent[]>(keys.agents) ?? []) if (a.id === ev.agentId && a.mainThreadId !== ev.threadId) inv(keys.thread(a.mainThreadId))
      inv(keys.tasks(ev.agentId))
      inv(keys.schedules(ev.agentId))
      inv(keys.watches(ev.agentId))
      inv(keys.todos(ev.agentId))
      break
    case 'connectors.changed':
      inv(keys.connectors)
      inv(['connector'])
      inv(keys.plugins)
      break
    case 'computer.changed':
      inv(keys.computer)
      inv(keys.computerHealth)
      inv(keys.fileRoots)
      // whether Claude is signed in is read from the computer: it can be answered once that's up
      inv(keys.brains)
      break
    case 'approvals.changed':
      inv(keys.approvals(ev.agentId))
      break
    case 'brains.changed':
      inv(keys.brains)
      inv(['brainLogin'])
      break
    case 'backups.changed':
      inv(keys.backups)
      break
    case 'voice.changed':
      inv(keys.voice)
      break
    case 'ring.changed':
      inv(keys.ring)
      break
    case 'phones.changed':
      inv(keys.phones)
      break
    case 'profile.changed':
      inv(keys.profile)
      inv(keys.memoryFile('shared/USER.md'))
      inv(['memory'])
      break
  }
}

/** What an app does with igor's events */
export type Follow = Pick<StreamOptions, 'onEvent' | 'onReconnect' | 'onStatus'>

/** `restWhenHidden`: for a phone; a browser's tab says what's new while nobody looks at it */
export const openAppEvents = (follow: Follow, restWhenHidden = false): Pick<Stream, 'close'> => openStream({ path: () => '/api/events', restWhenHidden, ...follow })

/** `open`: how this app listens; the browser's tabs do it together (web/lib/app-events.ts) */
export function useAppEvents(qc: QueryClient, open = openAppEvents) {
  useEffect(() => {
    const events = open({
      onEvent: (data, name) => {
        if (name === 'message') invalidateFor(qc, data as AppEvent)
      },
      onStatus: setConnection,
      // after a gap we may have missed changes: refresh everything that is on screen
      onReconnect: () => {
        void qc.invalidateQueries()
        backAgain()
      },
    })
    return () => events.close()
  }, [qc, open])
}
