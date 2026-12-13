// What differs between the places igor's UI runs in: the browser and the phone. Each app sets it once, before it draws.

export interface Host {
  /** igor's address: '' in the browser, which igor serves itself, https://… on the phone */
  address: string
  /** what lets this client in; nothing in the browser, which sends its cookies itself */
  headers(): Record<string, string>
  /** the tab or the app is in front */
  awake(): boolean
  /** It comes to the front or goes away, or igor can be asked again: the network is back, or the sign-in (true, if it's in front). Returns what stops it. */
  onAwake(fn: (awake: boolean) => void): () => void
  /** says that something went wrong, for a moment */
  error(message: string): void
  /** says what was just done, with a way back for six seconds */
  undo(message: string, back: () => void): void
  /** igor took this client off its list of phones */
  removed(): void
  /** small things this device remembers */
  store: Store
  /** what the person gave the app, where this device has it (kept.ts); null: it's gone */
  file?(uri: string): Blob | null
  /** What igor said, for the first moment after a start. A browser keeps none of it. */
  cache: Store | null
}

export interface Store {
  get(key: string): string | null
  set(key: string, value: string | null): void
}

export let host: Host
export const setHost = (h: Host) => {
  host = h
}
