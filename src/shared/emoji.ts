// One emoji, always written the same, whichever app it comes from. (Not for the phone's app: its regular expressions don't know emoji.)

const ONE = new RegExp('^\\p{RGI_Emoji}$', 'v')
/** what has to be followed by U+FE0F to be in colour; some apps leave it out */
const PLAIN = /\p{Emoji}(?<!\p{Emoji_Presentation})(?![\u{1F3FB}-\u{1F3FF}])/gu

/** The text when it's one emoji ("❤" is "❤️"), else null. */
export function asEmoji(text: string): string | null {
  const emoji = text.trim().replace(/️/g, '').replace(PLAIN, '$&️')
  return ONE.test(emoji) ? emoji : null
}

/** Without its skin tone and U+FE0F */
export const bareEmoji = (text: string) => text.replace(/[\u{1F3FB}-\u{1F3FF}]|️/gu, '')

/** What says yes or no to a question, bare */
export const YES_EMOJI = ['👍', '👌', '✅', '✔', '☑']
export const NO_EMOJI = ['👎', '❌', '🚫', '✖', '❎']

export const isAnswer = (emoji: string) => [...YES_EMOJI, ...NO_EMOJI].includes(bareEmoji(emoji))
