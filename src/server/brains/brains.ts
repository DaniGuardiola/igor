// The brains registry: Claude (default) and ChatGPT behind one interface. No fallback between them:
// each agent picks one, and a signed-out or rate-limited brain just says so.
import type { BrainId, BrainStatus } from '@shared/types'
import { logger } from '../log'
import type { BrainsService, Services } from '../services'
import { createChatgptBrain } from './chatgpt'
import { createClaudeBrain } from './claude'
import { createHarness } from './harness'
import type { Brain } from './types'

const log = logger('brains')

export function createBrains(s: Services): BrainsService {
  const harness = createHarness(s)
  const brains: Record<BrainId, Brain> = {
    claude: createClaudeBrain(s, { harness }),
    chatgpt: createChatgptBrain(s, { harness }),
  }
  return {
    harness,
    get(id: BrainId): Brain {
      const b = brains[id]
      if (!b) throw new Error(`Unknown brain "${id}"`)
      return b
    },
    async status(): Promise<BrainStatus[]> {
      return Promise.all(
        (Object.values(brains) as Brain[]).map(async (b): Promise<BrainStatus> => {
          try {
            return await b.status()
          } catch (e) {
            log.warn(`status of ${b.id} failed`, e)
            return {
              id: b.id,
              name: b.id === 'claude' ? 'Claude' : 'ChatGPT',
              state: 'unavailable',
              detail: `Couldn't check ${b.id === 'claude' ? 'Claude' : 'ChatGPT'}: ${(e as Error)?.message ?? e}`,
              models: [],
              account: null,
              defaultModel: '',
            }
          }
        }),
      )
    },
    async stop() {
      harness.stop()
      await Promise.allSettled((Object.values(brains) as Brain[]).map((b) => b.stop?.()))
    },
  }
}
