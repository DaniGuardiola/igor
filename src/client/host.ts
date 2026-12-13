// STAND-IN until mob-client is merged: take that branch's file.
export interface Host {
  address: string
  headers(): Record<string, string>
  awake(): boolean
  onAwake(fn: (awake: boolean) => void): () => void
  error(message: string): void
  store: { get(key: string): string | null; set(key: string, value: string | null): void }
}
export let host: Host
export const setHost = (h: Host) => void (host = h)
