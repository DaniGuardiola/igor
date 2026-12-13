// igor/plugin: all that the code of a plugin gets from igor. Every name here is a promise to whoever writes one.
import type { z } from 'zod'
import type { FlowField } from '@shared/types'

export { z } from 'zod'

export interface Igor {
  /** what the owner filled in (`fields`), and what connect() returned */
  values: Record<string, string>
  owner: { name: string; timezone: string }
  /** its own folder, the only one it can write to; kept across updates, gone when it's disconnected */
  dir: string
  signal: AbortSignal
}

export type Field = FlowField

/** One question, or something to do elsewhere. */
export interface Step {
  title: string
  detail?: string
  /** a page to open */
  action?: { label: string; url: string }
  /** none: it's only the choices */
  fields?: Field[]
  /** other ways to answer, a button each, or a list to pick from: up to 3000, with a search when there are many */
  choices?: { id: string; label: string }[]
  /** what was wrong with the last answer */
  error?: string
}

export interface Connecting extends Igor {
  /** busy with something worth a line. `progress` is 0 to 1, when that's known. */
  working(title: string, progress?: number): void
  /** the answer by field, or `choice` when one of the choices was pressed */
  ask(step: Step): Promise<Record<string, string>>
  /** the owner does something elsewhere; `done` is asked every 2 seconds */
  until(step: Omit<Step, 'fields' | 'choices' | 'error'>, done: () => Promise<boolean> | boolean): Promise<void>
}

export interface Account {
  /** as whom: an email, a username, a place */
  account?: string | null
  /** one more thing worth a line: "3 calendars" */
  extra?: string | null
  /** when the owner's yes runs out: igor says it in time. `what`: one of several, "Monzo"; none: the plugin's name */
  ends?: { on: string; what?: string }[]
  /** kept, and in `Igor.values` from then on */
  values?: Record<string, string>
}

export interface Tool<I extends z.ZodRawShape = z.ZodRawShape> {
  /** for the model: what it does, and when to use it */
  about: string
  input: I
  /** text, anything JSON, or { image: base64, type: 'image/png' }. The message of an error goes to the assistant. */
  run(args: z.infer<z.ZodObject<I>>, igor: Igor): Promise<unknown>
}

export interface PluginEvent {
  /** "Email from Ana: Friday dinner" */
  summary: string
  /** what `watch.match` in igor.json looks at */
  data: Record<string, unknown>
}

export interface Plugin {
  /** only when `fields` in igor.json aren't enough. Write into `dir` only at the end: until then the old sign-in works. */
  connect?(igor: Connecting): Promise<Account>
  /** right after connecting, and for "Check again". Throw what's wrong. */
  check?(igor: Igor): Promise<Account | void>
  disconnect?(igor: Igor): Promise<void>
  tools?: Record<string, Tool<any>>
  /** `since` is what it returned last, once those events were delivered; null the first time, which only says where to begin */
  watch?(since: any, igor: Igor): Promise<{ since: unknown; events: PluginEvent[] }>
}

/** only so that `run` knows the types of `input` */
export const tool = <I extends z.ZodRawShape>(t: Tool<I>) => t

export const definePlugin = (p: Plugin) => p

/** Throw it when the service doesn't let the owner in (any more): they are asked to sign in again. */
export class SignedOut extends Error {
  constructor(message = 'Signed out.') {
    super(message)
  }
}
