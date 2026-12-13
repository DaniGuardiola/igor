// Subscribes to GET /api/events and refreshes the queries each change touches.
import { useEffect } from 'react'
import type { QueryClient } from '@tanstack/react-query'
import type { AppEvent } from './api'
import { keys } from './queries'
import { openStream } from './stream'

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
    case 'phones.changed':
      inv(keys.phones)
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
    const stream = openStream({
      path: () => '/api/events',
      onEvent: (data, name) => {
        if (name === 'message') invalidateFor(qc, data as AppEvent)
      },
      // after a gap we may have missed changes: refresh everything that is on screen
      onReconnect: () => void qc.invalidateQueries(),
    })
    return stream.close
  }, [qc])
}
