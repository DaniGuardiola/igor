// ⌘K's way of looking: what was typed is the beginning of words, in a name first, then in what else it's known by.

export interface Findable {
  name: string
  /** other words for it */
  words?: string
}

const plain = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
const wordsOf = (s: string) =>
  plain(s)
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean)

/** 0: the name starts with it · 1: the beginnings of words in the name · 2: other words, too · null: not this one */
function rank(of: Findable, typed: string[]): 0 | 1 | 2 | null {
  const name = wordsOf(of.name)
  if (name.join(' ').startsWith(typed.join(' '))) return 0
  const isIn = (words: string[]) => (t: string) => words.some((w) => w.startsWith(t))
  if (typed.every(isIn(name))) return 1
  return typed.every(isIn([...name, ...wordsOf(of.words ?? '')])) ? 2 : null
}

/** The ones that fit, the best first; as good as each other, they stay in their order. */
export function find<T extends Findable>(all: T[], query: string): T[] {
  const typed = wordsOf(query)
  if (!typed.length) return []
  const found = all.flatMap((item) => {
    const at = rank(item, typed)
    return at === null ? [] : [{ item, at }]
  })
  return found.sort((a, b) => a.at - b.at).map((f) => f.item)
}
