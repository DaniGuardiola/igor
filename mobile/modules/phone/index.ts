import { NativeModule, requireNativeModule } from 'expo'

/** The app's own part of Android. `address` is always igor's origin, such as https://igor.example.com. */
export const Phone = requireNativeModule<{
  /** the igor this phone is connected to; `id`: the number igor knows the phone by, null until igor gave one */
  igor(): { address: string; id: string | null } | null
  connect(to: { address: string; id: string | null }): void
  /** forgets igor: address, number, every cookie, and all that came from there */
  disconnect(): Promise<void>
  /** what lets this phone in at that address: its cookies, and the phone's number at the igor it's connected to */
  headers(address: string): Record<string, string>
  /** forgets that address's cookies; without one, all of them */
  dropCookies(address?: string): void
  /** the text in a QR code; null when they go back */
  scan(): Promise<string | null>
}>('Phone')

interface Copied {
  /** null: it's over 25 MB */
  uri: string | null
  name: string
  mime: string
  size: number
}

/** Files on their way into the app, and out of it. */
export const Files = requireNativeModule<
  InstanceType<typeof NativeModule<{ pasted: (e: { field: number; files: Copied[] }) => void }>> & {
    /** a photo from the system's camera app; null when they go back */
    photo(): Promise<string | null>
    /** the photos and videos they pick; none when they go back */
    photos(): Promise<{ uri: string; name: string }[]>
    /** a copy of the app's own, which stays until it's deleted; a big picture is made smaller */
    keep(uri: string, name?: string): Promise<Copied>
    /** what another app shared with this one, once */
    shared(): { text: string | null; uris: string[] } | null
    /** files that are pasted into a text field come as `pasted` */
    takePastes(field: unknown): Promise<void>
    /** into the phone's pictures, videos or downloads; false where Android is too old for it */
    save(uri: string, name: string, mime: string): Promise<boolean>
  }
>('Files')

/** The microphone. Nothing else on the phone plays while it records. */
export const Voice = requireNativeModule<{
  start(): Promise<void>
  /** 0 to 1, since the last time it was asked */
  loudness(): number
  /** where the recording is; null when there's nothing in it */
  stop(): Promise<string | null>
}>('Voice')
