// Signing in on a service's own page (OAuth), for connectors that are an MCP server at an address.
import type { OAuthClientProvider } from '@modelcontextprotocol/sdk/client/auth.js'
import type { Manifest } from '@shared/plugin'
import type { ConnectFlow } from '../flow'

/** The service's page sends the browser here. */
export const BACK_PATH = '/api/connect/back'

export interface SignInTo {
  url: string
  name: string
  /** where the sign-in is kept: ~/.igor/connectors/<id>/oauth.json */
  file: string
  oauth: NonNullable<Manifest['oauth']>
  /** the owner's own, or the project's; none: igor registers itself there */
  client?: { id: string; secret?: string }
}

/** asks, waits, and returns what makes it the sign-in (`save`); until then the old one works */
export async function signIn(_flow: ConnectFlow, _to: SignInTo): Promise<{ provider: OAuthClientProvider; save(): void }> {
  throw new Error('Not yet.')
}

/** the sign-in that's kept, and the `fetch` to use with it; null: there is none */
export function savedProvider(_to: SignInTo, _onSignedOut: () => void): { provider: OAuthClientProvider; fetch: typeof fetch } | null {
  throw new Error('Not yet.')
}

/** tell the service that it's over, if it wants to know; gives up after 5 seconds and never throws */
export async function revoke(_to: SignInTo): Promise<void> {
  throw new Error('Not yet.')
}

/** a browser came back from the service's page; false: nobody waits for it (any more) */
export function cameBack(_query: URLSearchParams): boolean {
  throw new Error('Not yet.')
}
