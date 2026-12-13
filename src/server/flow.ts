// Connecting something, one step after the other: a connector's connect() is plain code that says what it's doing and asks
// for what it needs, and every app then looks the same in the web app (FlowStep; nothing here knows about any of them).
import type { FlowField, FlowStep } from '@shared/types'

/** `url` opens where the owner is; `run` happens on igor's machine */
export type FlowAction = { label: string; url: string } | { label: string; run: () => Promise<unknown> }

interface Shown {
  title: string
  detail?: string
  action?: FlowAction
}

export interface Asked extends Shown {
  /** none: it's only the choices */
  fields?: FlowField[]
  choices?: { id: string; label: string }[]
  /** what was wrong with the last answer */
  error?: string
}

export interface ConnectFlow {
  /** aborted when it's cancelled: stop the programs it started */
  signal: AbortSignal
  /** the address the owner has igor open at ("http://localhost:7420"): where a page they sign in on can send them back to */
  home: string
  /** igor is busy with something worth a line. `progress` is 0 to 1, when that's known. */
  working(title: string, progress?: number | null): void
  /** the owner does something elsewhere (signs in on a page, says yes in an app); whoever calls it notices when it's done. `code`: to type there */
  you(step: Shown & { code?: string }): void
  /** the same, until `done` says so (asked again every other second; nobody presses "Check again") */
  until(step: Shown, done: () => Promise<boolean> | boolean): Promise<void>
  /** asks for something; resolves with the trimmed answer (a secret or a file as it is; a file's name is under `<key>Name`), or with `choice` and no fields when one of the choices was pressed */
  ask(step: Asked): Promise<Record<string, string>>
}

/** Cancelled, not failed. */
export class FlowStopped extends Error {
  constructor() {
    super('Stopped.')
  }
}

const LOOK_AGAIN = 2_000

export class Flow implements ConnectFlow {
  step: FlowStep | null = null
  private n: number
  private act: (() => Promise<unknown>) | null = null
  private answered: ((values: Record<string, string>) => void) | null = null
  /** the last answer, without its secrets: asked again because something was wrong with it, it's still there */
  private typed: Record<string, string> = {}
  private ac = new AbortController()
  readonly signal = this.ac.signal

  /** `from`: step numbers go on from there, so an answer to an earlier try is never taken for this one's */
  constructor(
    from: number,
    private changed: () => void,
    readonly home = '',
    private every = LOOK_AGAIN,
  ) {
    this.n = from
  }

  get last() {
    return this.n
  }

  private show(kind: FlowStep['kind'], s: Asked & { progress?: number | null; code?: string }) {
    if (this.signal.aborted) throw new FlowStopped()
    const same = kind === 'working' && this.step?.kind === kind && this.step.title === s.title
    this.act = s.action && 'run' in s.action ? s.action.run : null
    this.answered = null
    this.step = {
      n: same ? this.n : ++this.n,
      kind,
      title: s.title,
      detail: s.detail ?? null,
      progress: s.progress ?? null,
      action: s.action ? { label: s.action.label, url: 'url' in s.action ? s.action.url : null } : null,
      code: s.code ?? null,
      fields: (s.fields ?? []).map((f) => (s.error && f.kind === 'text' && f.value === undefined && this.typed[f.key] ? { ...f, value: this.typed[f.key] } : f)),
      choices: s.choices ?? [],
      error: s.error ?? null,
    }
    this.changed()
  }

  working(title: string, progress: number | null = null) {
    // a download reports all the time: only what can be seen is news
    if (this.step?.kind === 'working' && this.step.title === title && Math.round((this.step.progress ?? -1) * 100) === Math.round((progress ?? -1) * 100)) return
    this.show('working', { title, progress })
  }

  you(step: Shown & { code?: string }) {
    this.show('you', step)
  }

  async until(step: Shown, done: () => Promise<boolean> | boolean) {
    if (await done()) return
    this.show('you', step)
    for (;;) {
      await this.pause(this.every)
      if (await done()) return
    }
  }

  ask(step: Asked): Promise<Record<string, string>> {
    return new Promise((resolve, reject) => {
      this.show('ask', step)
      const stop = () => reject(new FlowStopped())
      this.signal.addEventListener('abort', stop, { once: true })
      this.answered = (values) => {
        this.signal.removeEventListener('abort', stop)
        this.answered = null
        resolve(values)
      }
    })
  }

  private pause(ms: number): Promise<void> {
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => {
        this.signal.removeEventListener('abort', stop)
        resolve()
      }, ms)
      const stop = () => {
        clearTimeout(t)
        reject(new FlowStopped())
      }
      if (this.signal.aborted) stop()
      else this.signal.addEventListener('abort', stop, { once: true })
    })
  }

  // ── what the owner does with it ──
  /** false: that step is over, or it doesn't ask for anything */
  answer(n: number, values: Record<string, string>): boolean {
    if (this.step?.n !== n || !this.answered) return false
    const out: Record<string, string> = {}
    const choice = this.step.choices.find((c) => c.id === values.choice)
    if (choice) out.choice = choice.id
    else if (!this.step.fields.length) return false
    else
      for (const f of this.step.fields) {
        const value = values[f.key] ?? ''
        out[f.key] = f.kind === 'secret' || f.kind === 'file' ? value : value.trim()
        if (f.kind === 'file') out[`${f.key}Name`] = values[`${f.key}Name`] ?? ''
      }
    const go = this.answered
    this.typed = Object.fromEntries(this.step.fields.filter((f) => f.kind === 'text' && out[f.key]).map((f) => [f.key, out[f.key]!]))
    // until the next step comes
    this.step = { ...this.step, n: ++this.n, kind: 'working', error: null, fields: [], choices: [], action: null, detail: null }
    this.changed()
    go(out)
    return true
  }

  /** false: that step is over, or there's nothing to do on this machine */
  async perform(n: number): Promise<boolean> {
    if (this.step?.n !== n || !this.act) return false
    await this.act()
    return true
  }

  stop() {
    this.ac.abort()
  }

  fail(e: unknown) {
    this.act = null
    this.answered = null
    this.step = { n: ++this.n, kind: 'failed', title: e instanceof Error ? e.message : String(e), detail: null, progress: null, action: null, code: null, fields: [], choices: [], error: null }
    this.changed()
  }
}
