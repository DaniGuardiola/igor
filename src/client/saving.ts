// Changes of a list on their way to igor: one after the other, in the order they were made.
const going = new Map<string, Promise<unknown>>()

/** `send`, after the ones before it. Says if it was the last one, so that the list can be read again. */
export async function inTurn<T>(list: readonly unknown[], send: () => Promise<T>, onLast: () => void): Promise<T> {
  const key = list.join()
  const mine = Promise.resolve(going.get(key)).then(send)
  const over = mine.then(
    () => {},
    () => {},
  )
  going.set(key, over)
  try {
    return await mine
  } finally {
    if (going.get(key) === over) {
      going.delete(key)
      onLast()
    }
  }
}

/** when igor has them all: what it says before that lacks the last ones */
export const saved = (list: readonly unknown[]) => Promise.resolve(going.get(list.join()))
