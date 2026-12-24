// Where new versions of Claude Code and Codex are found: npm (the version behind a tag, and whether it was withdrawn),
// and for Claude Code the release manifest Anthropic publishes for each version, whose sdkCompat.testedWrapperVersions
// lists the Agent SDK versions it was tested with. Asked from the Mac; a small document each time.
import { isPlain, type Cli } from './harness-plan'

export const NPM = 'https://registry.npmjs.org'
export const CLAUDE_RELEASES = 'https://downloads.claude.ai/claude-code-releases'
export const PACKAGES: Record<Cli, string> = { claude: '@anthropic-ai/claude-code', codex: '@openai/codex' }
const TIMEOUT_MS = 15_000

export type Fetch = (url: string, init?: RequestInit) => Promise<Response>

export interface Registry {
  /** the version behind a tag ("latest") or a version itself (one npm doesn't have: withdrawn); throws when npm can't be asked */
  version(cli: Cli, tagOrVersion: string): Promise<{ version: string; deprecated: boolean }>
  /** the Agent SDK versions that Claude Code version was tested with; null: it has no manifest (yet); throws when it can't be asked */
  tested(version: string): Promise<string[] | null>
}

export function createRegistry(fetchFn: Fetch = fetch): Registry {
  const get = (url: string, accept = 'application/json') => fetchFn(url, { headers: { accept }, signal: AbortSignal.timeout(TIMEOUT_MS) })
  return {
    async version(cli, tag) {
      const r = await get(`${NPM}/${PACKAGES[cli].replace('/', '%2f')}/${encodeURIComponent(tag)}`)
      // unpublished
      if (r.status === 404 && isPlain(tag)) return { version: tag, deprecated: true }
      if (!r.ok) throw new Error(`npm said ${r.status} for ${PACKAGES[cli]}@${tag}`)
      const j = (await r.json()) as { version?: unknown; deprecated?: unknown }
      if (typeof j.version !== 'string') throw new Error(`npm gave no version for ${PACKAGES[cli]}@${tag}`)
      return { version: j.version, deprecated: typeof j.deprecated === 'string' ? j.deprecated.length > 0 : !!j.deprecated }
    },
    async tested(version) {
      const r = await get(`${CLAUDE_RELEASES}/${encodeURIComponent(version)}/manifest.json`)
      if (r.status === 404 || r.status === 403) return null
      if (!r.ok) throw new Error(`the Claude Code ${version} manifest: ${r.status}`)
      const j = (await r.json()) as { version?: unknown; sdkCompat?: { testedWrapperVersions?: unknown } }
      const list = j.sdkCompat?.testedWrapperVersions
      if (j.version !== version || !Array.isArray(list)) return null
      return list.filter((v): v is string => typeof v === 'string')
    },
  }
}
