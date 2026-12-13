// The emoji there are to react with. Their names are what a screen reader says.

export interface Emoji {
  emoji: string
  name: string
}

const named = (line: string): Emoji[] =>
  line.split(', ').map((one) => {
    const at = one.indexOf(' ')
    return { emoji: one.slice(0, at), name: one.slice(at + 1) }
  })

/** the first ones */
export const QUICK = named('👍 Thumbs up, ❤️ Heart, 😂 Laughing, 😮 Surprised, 😢 Sad, 🙏 Thank you')

/** … and the rest, a group a row */
export const MORE = [
  named('👌 OK, 👎 Thumbs down, ✅ Yes, ❌ No, 👏 Applause, 🙌 Hands up, 👋 Wave, 🤝 Handshake, 💪 Strong, 🤞 Fingers crossed'),
  named('😊 Smiling, 😍 In love, 😘 Kiss, 😉 Wink, 😅 Phew, 🤣 Rolling with laughter, 😎 Cool, 🥳 Party, 🤗 Hug, 🤩 Starstruck'),
  named('🤔 Thinking, 👀 Looking, 🙄 Eye roll, 😬 Awkward, 😴 Sleeping, 🤯 Mind blown, 😭 Crying, 😡 Angry, 🤦 Facepalm, 🤷 No idea'),
  named('🎉 Hooray, 🔥 Fire, 💯 Hundred, ⭐ Star, ✨ Sparkles, 🚀 Rocket, ☕ Coffee, 🍀 Good luck, 💔 Broken heart, ❤️‍🔥 Heart on fire'),
]
