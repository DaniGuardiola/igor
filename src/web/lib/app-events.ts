// Subscribes to GET /api/events and refreshes the queries each change touches.
import { useEffect } from 'react'
import type { QueryClient } from '@tanstack/react-query'
import type { AppEvent } from './api'
import { keys } from './queries'
import { openStream } from './sse'

export function invalidateFor(qc: QueryClient, ev: AppEvent) {
  const inv = (queryKey: readonly unknown[]) => void qc.invalidateQueries({ queryKey })
  switch (ev.type) {
    case 'agents.changed':
      inv(keys.agents)
      inv(keys.setup)
      inv(['agent'])
      inv(['avatars'])
      inv(keys.matrixAccounts)
      inv(keys.matrixSetup)
      break
    case 'thread.changed':
      inv(keys.thread(ev.threadId))
      inv(keys.tasks(ev.agentId))
      inv(keys.schedules(ev.agentId))
      inv(keys.watches(ev.agentId))
      inv(keys.todos(ev.agentId))
      break
    case 'connectors.changed':
      inv(keys.connectors)
      inv(['connector'])
      inv(keys.setup)
      break
    case 'computer.changed':
      inv(keys.computer)
      inv(keys.computerHealth)
      inv(keys.fileRoots)
      // whether Claude is signed in is read from the computer: it can be answered once that's up
      inv(keys.brains)
      inv(keys.setup)
      break
    case 'approvals.changed':
      inv(keys.approvals(ev.agentId))
      break
    case 'brains.changed':
      inv(keys.brains)
      inv(keys.setup)
      inv(['brainLogin'])
      break
    case 'backups.changed':
      inv(keys.backups)
      break
    case 'profile.changed':
      inv(keys.profile)
      inv(keys.setup)
      inv(keys.memoryFile('shared/USER.md'))
      inv(['memory'])
      break
  }
}

export function useAppEvents(qc: QueryClient) {
  useEffect(() => {
    return openStream({
      url: () => '/api/events',
      onMessage: (data) => {
        try {
          const ev = JSON.parse(data) as AppEvent
          if (ev && typeof ev.type === 'string') invalidateFor(qc, ev)
        } catch {
          // ignore malformed events
        }
      },
      // after a gap we may have missed changes: refresh everything that is on screen
      onReconnect: () => void qc.invalidateQueries(),
    })
  }, [qc])
}
