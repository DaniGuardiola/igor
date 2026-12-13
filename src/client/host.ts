// What differs between the places igor's UI runs in: the browser and the phone. Each app sets it once, before it draws.

export interface Host {
  /** igor's address: '' in the browser, which igor serves itself, https://… on the phone */
  address: string
  /** what lets this client in; nothing in the browser, which has a cookie */
  headers(): Record<string, string>
  /** the tab or the app is in front */
  awake(): boolean
  /** It comes to the front or goes away, or the network is back (true, if it's in front). Returns what stops it. */
  onAwake(fn: (awake: boolean) => void): () => void
  /** says that something went wrong, for a moment */
  error(message: string): void
  /** says what was just done, with a way back for six seconds */
  undo(message: string, back: () => void): void
  /** small things this device remembers */
  store: { get(key: string): string | null; set(key: string, value: string | null): void }
}

export let host: Host
export const setHost = (h: Host) => {
  host = h
}
