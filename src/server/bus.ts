import { EventEmitter } from 'node:events'
import type { ThreadEvent } from '@shared/types'

/**
 * In-process event bus.
 *  - `thread:<threadId>`  ThreadEvent (every event appended to a thread's log)
 *  - `app`                AppEvent (global changes the UI may want to refresh on)
 */
export type AppEvent =
  | { type: 'agents.changed' }
  | { type: 'thread.changed'; threadId: string; agentId: string }
  | { type: 'connectors.changed' }
  | { type: 'computer.changed' }
  | { type: 'approvals.changed'; agentId: string }
  | { type: 'brains.changed' }
  /** the owner's profile was saved (refresh /api/profile) */
  | { type: 'profile.changed' }
  | { type: 'backups.changed' }
  /** calls: turned on or off, how far the download is, one began or ended */
  | { type: 'voice.changed' }
  /** an assistant calls, the computers begin to ring, or it's over */
  | { type: 'ring.changed' }
  /** one was added or taken off */
  | { type: 'phones.changed' }

class Bus {
  private ee = new EventEmitter()
  constructor() {
    this.ee.setMaxListeners(0)
  }
  publishThread(threadId: string, ev: ThreadEvent) {
    this.ee.emit(`thread:${threadId}`, ev)
  }
  onThread(threadId: string, fn: (ev: ThreadEvent) => void): () => void {
    const key = `thread:${threadId}`
    this.ee.on(key, fn)
    return () => this.ee.off(key, fn)
  }
  publish(ev: AppEvent) {
    this.ee.emit('app', ev)
  }
  on(fn: (ev: AppEvent) => void): () => void {
    this.ee.on('app', fn)
    return () => this.ee.off('app', fn)
  }
}

export const bus = new Bus()
