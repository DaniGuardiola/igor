// Runs before every test file (bunfig.toml), each of which has its own globals and environment (`--parallel`).
// Tests must never meet the person's own igor: whoever looks for a home finds an empty one, also in the processes
// a test starts. `IS_TEST` in src/server/config.ts is the second lock on that door.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll } from 'bun:test'

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'igor-test-user-'))
process.env.NODE_ENV = 'test'
process.env.HOME = home
for (const name of Object.keys(process.env)) if (name.startsWith('IGOR_')) delete process.env[name]
// nor the plugins that are published, or the ones in plugins/: a test says which there are
process.env.IGOR_PLUGINS = 'http://127.0.0.1:9'
afterAll(() => fs.rmSync(home, { recursive: true, force: true }))

// In `bun test` (not in igor itself) Bun 1.4 tells the end of a child that is over before spawn() returns right there, when
// nobody can listen yet: whoever waits for it waits for ever. It happens to a file's first child on a busy machine.
const spawn = Bun.spawn
Bun.spawn = ((...args: [{ onExit?: (...how: unknown[]) => void }]) => {
  const { onExit } = args[0]
  let isBack = false
  if (onExit) args[0].onExit = (...how) => (isBack ? onExit(...how) : void setImmediate(onExit, ...how))
  try {
    return (spawn as (...args: unknown[]) => unknown)(...args)
  } finally {
    isBack = true
  }
}) as unknown as typeof Bun.spawn
