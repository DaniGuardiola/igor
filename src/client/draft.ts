// What is being written in a chat. This device remembers it, files included.
import { host } from './host'
import type { KeptFile } from './kept'
import type { ReplyPart } from '@shared/types'

export interface Draft {
  text: string
  files: KeptFile[]
  reply: ReplyPart | null
}

const key = (threadId: string) => `igor.draft.${threadId}`

export function readDraft(threadId: string): Draft {
  const empty = { text: '', files: [], reply: null }
  const kept = host.store.get(key(threadId)) ?? ''
  try {
    const draft = JSON.parse(kept) as Partial<Draft> | null
    // a reply from before it said which message it answers is no use
    if (typeof draft?.text === 'string') return { ...empty, ...draft, reply: draft.reply?.messageId ? draft.reply : null }
  } catch {}
  // before there were files and replies, only the text was kept
  return { ...empty, text: kept }
}

export const writeDraft = (threadId: string, d: Draft) => host.store.set(key(threadId), d.text.trim() || d.files.length || d.reply ? JSON.stringify(d) : null)
