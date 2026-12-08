// What the welcome page and the Mac app (macos/Welcome.swift) say to each other. No server runs yet, so there is
// nobody else to ask.

/** the igor this window shows; null when nobody has chosen yet */
export type Current = null | { kind: 'here' } | { kind: 'elsewhere'; address: string }

export interface ShellState {
  /** this Mac's name */
  machine: string
  current: Current
  /** is there an igor on this Mac already, whether the window shows it or not? */
  hereExists: boolean
}

/** Each one rejects with an error whose message is for people. */
export interface Shell {
  /** The first time, the answer comes when the splash is over. */
  state(): Promise<ShellState>
  /** Show (and start) this Mac's igor. Like `elsewhere`, it resolves when the app has taken the window over. */
  here(): Promise<unknown>
  /** Show the igor at this address, which is as it was typed: the app makes sense of it, and looks who answers. */
  elsewhere(address: string): Promise<unknown>
  /** Change nothing: show `current` again, if there is one, and forget an `elsewhere` that is still looking. */
  back(): Promise<unknown>
}

type Message = { ask: 'state' | 'here' | 'back' } | { ask: 'elsewhere'; address: string }

declare global {
  interface Window {
    webkit?: { messageHandlers: { igor: { postMessage(m: Message): Promise<unknown> } } }
  }
}

const ask = async (m: Message) => window.webkit!.messageHandlers.igor.postMessage(m)

const app: Shell = {
  state: () => ask({ ask: 'state' }) as Promise<ShellState>,
  here: () => ask({ ask: 'here' }),
  elsewhere: (address) => ask({ ask: 'elsewhere', address }),
  back: () => ask({ ask: 'back' }),
}

// `bun dev:web` has a stand-in, which isn't in the build
export const shell: Shell = import.meta.env.DEV && !window.webkit?.messageHandlers?.igor ? (await import('../dev/fake-shell')).fakeShell : app
