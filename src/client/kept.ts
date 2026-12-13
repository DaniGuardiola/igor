// What the person gave the app and igor doesn't have yet: a file, or a voice note whose words are wanted. It can be sent at once:
// this device keeps it, and igor gets it before the message (chat.ts). Only a phone has these; a browser keeps no files.
import type { UploadedFile } from '@shared/api'
import { api, ApiError } from './api'
import { host } from './host'
import { joinWords } from './reply'

export interface KeptFile extends UploadedFile {
  /** where this device has it. igor doesn't yet, and `id` is only for here. */
  uri?: string
  /** it was said: igor writes it down, and the words are all that's left of it */
  isVoice?: boolean
}

type Result = UploadedFile | string
const going = new Map<string, { result: Promise<Result>; ctrl: AbortController }>()

/** Where this device has a file that igor has, too: to show it, it needn't come back. */
export const here = new Map<string, string>()

/** igor's copy of it, or the words in it. While it's on its way, it's the same one however often it's asked for. */
export function bring(f: KeptFile): Promise<Result> {
  const before = going.get(f.id)
  if (before) return before.result
  const ctrl = new AbortController()
  const result = give(f, ctrl.signal)
  going.set(f.id, { result, ctrl })
  result.catch(() => going.delete(f.id))
  return result
}

async function give(f: KeptFile, signal: AbortSignal): Promise<Result> {
  const file = host.file?.(f.uri!)
  if (!file) throw new ApiError(`${f.name} is gone from this phone.`, 404)
  if (f.isVoice) {
    const words = (await api.transcribe(file, f.name, signal)).text.trim()
    if (!words) throw new ApiError('Didn’t catch anything in that recording.', 422)
    return words
  }
  const uploaded = await api.uploadFile(file, f.name, signal)
  here.set(uploaded.id, f.uri!)
  return uploaded
}

/** It isn't wanted any more. */
export function letGo(f: KeptFile) {
  going.get(f.id)?.ctrl.abort()
  going.delete(f.id)
}

/** The same message, now that igor has `f`: in its place is igor's copy, or its words are at the end of the text. */
export function withResult(m: { text: string; files: KeptFile[] }, f: KeptFile, got: Result) {
  if (typeof got === 'string') return { text: joinWords(m.text, got), files: m.files.filter((x) => x.id !== f.id) }
  return { text: m.text, files: m.files.map((x) => (x.id === f.id ? got : x)) }
}
