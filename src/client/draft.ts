// What is being written in a chat. This device remembers it, files that are uploaded included.
import type { UploadedFile } from '@shared/api'
import { host } from './host'
import type { Reply } from './quote'

export interface Draft {
  text: string
  files: UploadedFile[]
  reply: Reply | null
}

const key = (threadId: string) => `igor.draft.${threadId}`

export function readDraft(threadId: string): Draft {
  const empty = { text: '', files: [], reply: null }
  const kept = host.store.get(key(threadId)) ?? ''
  try {
    const draft = JSON.parse(kept) as Partial<Draft> | null
    if (typeof draft?.text === 'string') return { ...empty, ...draft }
  } catch {}
  // before there were files and replies, only the text was kept
  return { ...empty, text: kept }
}

export const writeDraft = (threadId: string, d: Draft) => host.store.set(key(threadId), d.text.trim() || d.files.length || d.reply ? JSON.stringify(d) : null)
