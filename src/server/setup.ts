// What the setup screen needs: the owner's profile, brains, connectors, Matrix bots.
import type { SetupState } from '@shared/types'
import type { Services, SetupService } from './services'
import { ownerProfile, ownerTimezone } from './owner'
import { logger } from './log'

const log = logger('setup')
const STEP_TIMEOUT_MS = 8_000

async function safely<T>(what: string, fn: () => T | Promise<T>, fallback: T): Promise<T> {
  let timer: NodeJS.Timeout | undefined
  try {
    return await Promise.race([
      Promise.resolve().then(fn),
      new Promise<T>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`${what} took too long`)), STEP_TIMEOUT_MS)
      }),
    ])
  } catch (e) {
    log.warn(`setup: ${what} failed`, e)
    return fallback
  } finally {
    clearTimeout(timer)
  }
}

export function createSetup(s: Services): SetupService {
  return {
    async state(): Promise<SetupState> {
      const [brains, connectors, matrixBots] = await Promise.all([
        safely('brain status', () => s.brains.status(), []),
        safely('connectors', () => s.connectors.list(), []),
        safely('matrix bots', () => s.matrix.bots(), []),
      ])
      return { hasAgents: s.agents.list().some((a) => !a.setup), owner: ownerProfile(), timezone: ownerTimezone(), brains, connectors, matrixBots }
    },
  }
}
