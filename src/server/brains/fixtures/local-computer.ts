// Tests: igor's computer stood in by this Mac. Commands that would go to `docker exec … igor-run
// <session> bash -c <script>` run as a local `bash -c <script>` in their own process group, with only
// the environment the provider gives (plus PATH/HOME to find node), and `igor-run --kill` kills that
// group. Every spawn is recorded so tests can check argv and environment.
import { spawn, type ChildProcess } from 'node:child_process'
import type { ComputerProcessDeps } from '../codex-sandbox'

export interface Spawned {
  argv: string[]
  env: Record<string, string>
  secretEnv: Record<string, string>
  child: ChildProcess
}

export function localComputer() {
  const spawned: Spawned[] = []
  const killed: string[] = []
  const groups = new Map<string, number>()
  const deps: ComputerProcessDeps = {
    spawn(argv, o) {
      const [, session, shell, flag, script, ...rest] = argv
      if (shell !== 'bash' || flag !== '-c') throw new Error(`unexpected argv ${JSON.stringify(argv)}`)
      const child = spawn('bash', ['-c', script, ...rest], {
        detached: true,
        stdio: ['pipe', 'pipe', 'pipe'],
        env: { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: process.env.HOME ?? '/tmp', ...o.env, ...o.secretEnv },
      })
      if (child.pid) groups.set(session, child.pid)
      spawned.push({ argv, env: o.env, secretEnv: o.secretEnv, child })
      return child
    },
    async kill(session) {
      killed.push(session)
      const pid = groups.get(session)
      if (!pid) return
      try {
        process.kill(-pid, 'SIGTERM')
      } catch {}
    },
  }
  return { deps, spawned, killed }
}
