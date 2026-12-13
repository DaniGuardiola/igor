// A plugin's code runs in a process of its own (src/plugin/host.ts), in a macOS sandbox that only lets it reach its
// folders and its hosts.
import type { McpLaunch } from '../connectors/mcp-client'

/** what the process gets to know (IGOR_GIVEN) */
export interface Given {
  id: string
  values: Record<string, string>
  owner: { name: string; timezone: string }
}

export interface SandboxedPlugin {
  id: string
  /** its files, which it can only read */
  dir: string
  /** the folder it can write to */
  data: string
  hosts: string[]
  given: Given
}

/** throws when there's no sandbox: without one it doesn't run */
export async function launchPlugin(_p: SandboxedPlugin): Promise<McpLaunch> {
  throw new Error('Not yet.')
}
