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
  /** the text in a QR code; null when they go back */
  scan(): Promise<string | null>
  /** notifications aren't turned off */
  mayNotify(): boolean
  /** igor's news may come; `key`: ServiceStatus.pushKey */
  register(key: string): Promise<void>
  /** the chat on the screen: its messages need no notification */
  looking(chat: string | null): void
  /** the assistants, for the menu of the app's icon and as who writes; `path`: their chat */
  shortcuts(all: { chat: string; name: string; avatar: string | null; path: string }[]): Promise<void>
  /** replies from a notification in these chats that igor didn't get; they are the app's from then on */
  unsent(chats: string[]): { id: string; chat: string; text: string }[]
}

/** The app's own part of Android. `address` is always igor's origin, such as https://igor.example.com. */
export const Phone = requireNativeModule<PhoneModule>('Phone')
