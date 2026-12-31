import { type NativeModule, requireNativeModule } from 'expo'

declare class PhoneModule extends NativeModule<{
  /** there is something in unsent() */
  unsent(): void
}> {
  /** the igor this phone is connected to; `id`: the number igor knows the phone by, null until igor gave one */
  igor(): { address: string; id: string | null } | null
  connect(to: { address: string; id: string | null }): void
  /** forgets igor: address, number, every cookie, and all that came from there */
  disconnect(): Promise<void>
  /** what lets this phone in at that address: its cookies, and the phone's number at the igor it's connected to */
  headers(address: string): Record<string, string>
  /** forgets that address's cookies; without one, all of them */
  dropCookies(address?: string): void
  /** the app's own light or dark, also for what Android draws while it starts */
  theme(name: 'system' | 'light' | 'dark'): void
  /** notifications aren't turned off */
  mayNotify(): boolean
  /** an assistant that calls may take the whole screen, also while the phone is locked */
  mayRing(): boolean
  /** Android's page to allow it */
  letRing(): void
  /** notifications only say who wrote */
  hidesText(): boolean
  hideText(on: boolean): Promise<void>
  /** igor's news may come; `key`: ServiceStatus.pushKey */
  register(key: string): Promise<void>
  /** the chat on the screen: its messages need no notification */
  looking(chat: string | null): void
  /** the assistants, for the menu of the app's icon and as who writes; `folder`: what their colour comes from, `path`: their chat */
  shortcuts(all: { chat: string; name: string; avatar: string | null; folder: string; path: string }[]): Promise<void>
  /** replies from a notification in these chats that igor didn't get; they are the app's from then on */
  unsent(chats: string[]): { id: string; chat: string; text: string }[]
}

/** The app's own part of Android. `address` is always igor's origin, such as https://igor.example.com. */
export const Phone = requireNativeModule<PhoneModule>('Phone')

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

interface Told {
  what: string
}

/** A call with an assistant: microphone, voice and line, also while the app is in the back (src/call-line.ts). One at a time. */
export const Call = requireNativeModule<
  InstanceType<
    typeof NativeModule<{
      /** `what`: what igor said (CallToClient), as JSON; sound isn't told */
      message(e: Told): void
      /** the line broke, and it's trying again */
      broken(): void
      /** it's over, and why */
      lost(e: Told): void
      /** ended in its notification */
      hungUp(): void
      /** where the voice comes out: 'speaker' or 'ear'; '': there's nothing to choose, as with a headset */
      sound(e: Told): void
    }>
  > & {
    /** `hello`: what it says to igor first, now and after each break. `isLoud`: as in `loud`. Fails without a microphone. */
    open(who: { name: string; avatar: string | null; folder: string; path: string }, hello: string, isLoud: boolean): Promise<void>
    hello(hello: string): void
    send(message: string): void
    mute(on: boolean): void
    /** out of the speaker, or for the ear, with the screen off while it's there; a headset goes before both */
    loud(on: boolean): void
    /** 0 to 1, since the last time it was asked */
    loudness(): number
    close(): void
  }
>('Call')
