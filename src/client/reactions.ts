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

/** … and the rest, seven in a row: under the first ones and what asks for these */
export const MORE = [
  named('👎 Thumbs down, 👌 OK, ✅ Yes, ❌ No, 👀 Looking, 🤔 Thinking, 🤷 No idea'),
  named('👏 Applause, 🙌 Hands up, 👋 Wave, 🤝 Deal, 💪 Strong, 🤞 Fingers crossed, 🫶 Heart hands'),
  named('😊 Smiling, 😍 In love, 😘 Kiss, 😉 Wink, 🤣 Rolling with laughter, 😎 Cool, 🥳 Party'),
  named('🤗 Hug, 🤩 Starstruck, 😅 Phew, 🙄 Eye roll, 😬 Awkward, 🤯 Mind blown, 😴 Sleeping'),
  named('🥺 Please, 😭 Crying, 😱 Shocked, 😡 Angry, 🤦 Facepalm, 🤒 Ill, 💔 Broken heart'),
  named('🎉 Hooray, 🔥 Fire, 💯 Hundred, ⭐ Star, ✨ Sparkles, 🚀 Rocket, 🍀 Good luck'),
]
