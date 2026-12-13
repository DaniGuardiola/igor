// The files of the message that's being written. They go on uploading while another page is open, so none is lost by looking around.
import { useMemo, useSyncExternalStore } from 'react'
import { toast } from 'sonner'
import type { UploadedFile } from '@shared/api'
import { api, humanError } from '@client/api'
import { readDraft, writeDraft } from '@client/draft'

const MAX_FILE = 25 * 1024 * 1024

export interface Attachment {
  key: string
  name: string
  size: number
  mime: string
  /** where this device has it; null: it isn't a picture */
  preview: string | null
  /** null: it's on its way, or that failed */
  uploaded: UploadedFile | null
  error: string | null
}

const attached = (f: UploadedFile): Attachment => ({
  key: f.id,
  name: f.name,
  size: f.size,
  mime: f.mime,
  preview: f.mime.startsWith('image/') ? api.fileUrl(f.id) : null,
  uploaded: f,
  error: null,
})

class Attachments {
  private list: Attachment[]
  private files = new Map<string, File>()
  private going = new Map<string, AbortController>()
  private watchers = new Set<() => void>()
  private count = 0

  constructor(private threadId: string) {
    this.list = readDraft(threadId).files.map(attached)
  }

  look = () => this.list
  watch = (fn: () => void) => {
    this.watchers.add(fn)
    return () => void this.watchers.delete(fn)
  }
  private set(list: Attachment[]) {
    this.list = list
    for (const fn of this.watchers) fn()
  }
  private change(key: string, change: Partial<Attachment>) {
    this.set(this.list.map((a) => (a.key === key ? { ...a, ...change } : a)))
  }

  add = (files: File[]) => {
    for (const file of files) {
      const name = file.name || 'pasted file'
      if (file.size > MAX_FILE) {
        toast.error(`${name} is over 25 MB.`)
        continue
      }
      const key = `new-${this.count++}`
      this.files.set(key, file)
      this.set([...this.list, { key, name, size: file.size, mime: file.type, preview: file.type.startsWith('image/') ? URL.createObjectURL(file) : null, uploaded: null, error: null }])
      void this.upload(key)
    }
  }

  upload = async (key: string) => {
    const file = this.files.get(key)!
    const ctrl = new AbortController()
    this.going.set(key, ctrl)
    this.change(key, { error: null })
    try {
      this.change(key, { uploaded: await api.uploadFile(file, file.name || 'pasted file', ctrl.signal) })
      // nobody there to keep it with the draft
      if (!this.watchers.size) writeDraft(this.threadId, { ...readDraft(this.threadId), files: this.list.flatMap((a) => a.uploaded ?? []) })
    } catch (e) {
      if (!ctrl.signal.aborted) this.change(key, { error: humanError(e) })
    }
  }

  remove = (key: string) => {
    this.let(key)
    this.set(this.list.filter((a) => a.key !== key))
  }
  restore = (files: UploadedFile[]) => this.set([...files.map(attached), ...this.list])
  clear = () => {
    for (const a of this.list) this.let(a.key)
    this.set([])
  }
  private let(key: string) {
    this.going.get(key)?.abort()
    this.going.delete(key)
    this.files.delete(key)
    const preview = this.list.find((a) => a.key === key)?.preview
    if (preview?.startsWith('blob:')) URL.revokeObjectURL(preview)
  }
}

const all = new Map<string, Attachments>()

export function useAttachments(threadId: string) {
  const of = useMemo(() => {
    const it = all.get(threadId) ?? new Attachments(threadId)
    all.set(threadId, it)
    return it
  }, [threadId])
  return { files: useSyncExternalStore(of.watch, of.look), add: of.add, upload: of.upload, remove: of.remove, restore: of.restore, clear: of.clear }
}
