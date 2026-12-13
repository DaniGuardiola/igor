import { requireNativeModule } from 'expo'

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
