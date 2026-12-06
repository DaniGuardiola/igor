// One tree over igor's folders: Assistants (agents/), Shared, Files, and the Workspaces and home folder in the computer.
// View, edit, upload, download, rename and trash; per-file history with diffs for agents/ and shared/.
import { useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import {
  ArrowLeft,
  Bot,
  ChevronRight,
  Code2,
  Download,
  File,
  FileCode2,
  FilePlus2,
  FileText,
  Folder,
  FolderOpen,
  FolderPlus,
  History,
  House,
  Image as ImageIcon,
  MoreHorizontal,
  Pencil,
  Share2,
  Trash2,
  Upload,
  Undo2,
  type LucideIcon,
} from 'lucide-react'
import { useEffect, useMemo, useRef, useState, type DragEvent, type ReactNode } from 'react'
import { toast } from 'sonner'
import type { FileEntry, FileRoot, FileRootInfo } from '@shared/types'
import { Markdown } from '@web/components/chat/markdown'
import { Button, buttonVariants } from '@web/components/ui/button'
import { Confirm, Dialog } from '@web/components/ui/dialog'
import { Input, Label } from '@web/components/ui/input'
import { Menu } from '@web/components/ui/menu'
import { Empty, Skeleton } from '@web/components/ui/misc'
import { Segmented } from '@web/components/ui/segmented'
import { Spinner } from '@web/components/ui/spinner'
import { api, ApiError, humanError } from '@web/lib/api'
import { keys, useAgents, useComputer, useFileRoots, useFiles } from '@web/lib/queries'
import { setUnsaved, unsavedFile } from '@web/lib/unsaved'
import { agentName, cn, formatBytes, formatRelative, readLocal, writeLocal } from '@web/lib/utils'
import { StartComputerButton } from './computer-off'
import { FileHistoryView } from './file-history'

const MAX_UPLOAD = 25 * 1024 * 1024
const LAST_KEY = 'igor.computer.files.path'
const VIEW_KEY = 'igor.computer.files.markdown'

const ROOT_ICON: Record<FileRoot, LucideIcon> = { agents: Bot, shared: Share2, files: Folder, workspace: Code2, home: House }

export const parentOf = (p: string) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '')
export const nameOf = (p: string) => p.slice(p.lastIndexOf('/') + 1)
const rootOf = (p: string) => p.split('/')[0] as FileRoot

/** "shared/.trash/2026…-a.md": something right in a root's trash (it can be put back or deleted for good) */
const trashItemOf = (p: string, root: FileRootInfo | undefined) => !!root && parentOf(p) === root.trashPath
/** a trashed name without the time stamp in front */
const untrashed = (name: string) => name.replace(/^\d{8}-\d{6}-(?:\d+-)?/, '') || name
const inTrashOf = (p: string, root: FileRootInfo | undefined) => !!root && (p === root.trashPath || p.startsWith(`${root.trashPath}/`))

/** asks before running `fn` when an edit isn't saved (the panel's Confirm) */
type Guard = (fn: () => void) => void

/** Where the panel is: a folder ("" = the roots) or a file. */
interface Location {
  path: string
  kind: 'dir' | 'file'
}

function fileIcon(e: Pick<FileEntry, 'kind' | 'preview' | 'name'>): LucideIcon {
  if (e.kind === 'dir') return Folder
  if (e.preview === 'image') return ImageIcon
  if (e.preview === 'markdown' || e.preview === 'pdf') return FileText
  if (e.preview === 'text') return /\.(m?[jt]sx?|py|sh|json|ya?ml|toml|css|html|rs|go|rb|sql)$/i.test(e.name) ? FileCode2 : FileText
  return File
}

/** After a change under `dir`: refresh what shows it (the memory list in settings reads agents/ and shared/ too). */
function refreshAfterChange(qc: QueryClient, ...paths: string[]) {
  for (const p of paths) {
    void qc.invalidateQueries({ queryKey: keys.files(p) })
    void qc.invalidateQueries({ queryKey: keys.fileContent(p) })
    void qc.invalidateQueries({ queryKey: keys.fileHistory(p) })
    const r = rootOf(p)
    if (r === 'agents' || r === 'shared') {
      void qc.invalidateQueries({ queryKey: ['memory'] })
      void qc.invalidateQueries({ queryKey: ['memoryFile'] })
    }
  }
}

/** A path that moved away: drop what was cached for it (refetching would only 404). */
function forget(qc: QueryClient, path: string) {
  for (const key of [keys.files(path), keys.fileContent(path), keys.fileHistory(path)]) qc.removeQueries({ queryKey: key })
}

export function FilesPanel({ initialPath }: { initialPath?: string }) {
  const navigate = useNavigate({ from: '/computer' })
  const roots = useFileRoots()
  const [loc, setLoc] = useState<Location | null>(null)
  const [editOnOpen, setEditOnOpen] = useState<string | null>(null)

  // where to start: the link's path, else the last place you were; the kind comes from its parent
  const start = initialPath ?? readLocal(LAST_KEY) ?? ''
  const startParent = useFiles(parentOf(start))
  useEffect(() => {
    if (loc) return
    if (!start) return setLoc({ path: '', kind: 'dir' })
    if (!roots.data) return
    // a trash isn't listed in its root (hidden): it's a folder
    if (roots.data?.some((r) => r.trashPath === start)) return setLoc({ path: start, kind: 'dir' })
    if (startParent.isLoading) return
    const hit = startParent.data?.entries.find((e) => e.path === start)
    setLoc(hit ? { path: hit.path, kind: hit.kind } : { path: startParent.data ? parentOf(start) : '', kind: 'dir' })
  }, [loc, start, startParent.isLoading, startParent.data, roots.data])

  // leaving an unsaved edit asks first (the tree, the crumbs, back, cancel)
  const [pending, setPending] = useState<{ run: () => void } | null>(null)
  const guard: Guard = (fn) => (unsavedFile() ? setPending({ run: fn }) : fn())
  useEffect(() => () => setUnsaved(null), [])

  const go = (next: Location, opts: { edit?: boolean } = {}) =>
    guard(() => {
      setLoc(next)
      setEditOnOpen(opts.edit ? next.path : null)
      writeLocal(LAST_KEY, next.path || null)
      void navigate({ search: (s) => ({ ...s, tab: 'files', path: next.path || undefined }), replace: true })
    })

  if (roots.error) return <Empty title="Couldn't load the files" className="pt-16">{humanError(roots.error)}</Empty>
  if (!roots.data || !loc) return <Skeleton className="h-full rounded-2xl" />

  return (
    <div className="grid h-full min-h-0 gap-3 md:grid-cols-[minmax(220px,280px)_minmax(0,1fr)]">
      <Tree roots={roots.data} loc={loc} onOpen={go} />
      <div className="min-h-0 overflow-hidden rounded-2xl border bg-card shadow-soft">
        {loc.kind === 'dir' ? (
          <FolderView key={loc.path} path={loc.path} roots={roots.data} onOpen={go} />
        ) : (
          <FileView key={loc.path} path={loc.path} roots={roots.data} onOpen={go} guard={guard} startEditing={editOnOpen === loc.path} />
        )}
      </div>
      <Confirm
        open={!!pending}
        onOpenChange={(o) => !o && setPending(null)}
        title="Discard your changes?"
        description={`What you typed in ${unsavedFile() ?? 'the file'} isn't saved yet.`}
        confirmLabel="Discard"
        destructive
        onConfirm={() => {
          const p = pending
          setPending(null)
          setUnsaved(null)
          p?.run()
        }}
      />
    </div>
  )
}

// ── Tree (desktop) ──────────────────────────────────────────────────────────

function Tree({ roots, loc, onOpen }: { roots: FileRootInfo[]; loc: Location; onOpen: (l: Location) => void }) {
  const [open, setOpen] = useState<Set<string>>(() => new Set())
  // keep the way to where you are open
  useEffect(() => {
    const parts = loc.path.split('/').filter(Boolean)
    const upTo = loc.kind === 'dir' ? parts.length : parts.length - 1
    setOpen((s) => {
      const next = new Set(s)
      for (let i = 1; i <= upTo; i++) next.add(parts.slice(0, i).join('/'))
      return next
    })
  }, [loc])
  const toggle = (p: string) =>
    setOpen((s) => {
      const next = new Set(s)
      if (next.has(p)) next.delete(p)
      else next.add(p)
      return next
    })
  return (
    <nav aria-label="Folders" className="hidden min-h-0 overflow-y-auto rounded-2xl border bg-card p-1.5 shadow-soft scrollbar-thin md:block">
      <ul>
        {roots.map((r) => (
          <li key={r.id}>
            <TreeRow
              depth={0}
              icon={ROOT_ICON[r.id]}
              label={r.label}
              title={r.absPath}
              dir
              expanded={open.has(r.path)}
              active={loc.path === r.path}
              dim={!r.available}
              onToggle={() => toggle(r.path)}
              onClick={() => onOpen({ path: r.path, kind: 'dir' })}
            />
            {open.has(r.path) && r.available ? <TreeChildren path={r.path} depth={1} open={open} loc={loc} toggle={toggle} onOpen={onOpen} /> : null}
          </li>
        ))}
      </ul>
    </nav>
  )
}

/** An assistant's folder goes by the assistant's name (a chat-made one is "assistant-x1y2z3" on disk). */
function useFolderLabel(): (path: string, name: string) => string {
  const agents = useAgents()
  return (path, name) => {
    const [root, folder, ...rest] = path.split('/')
    if ((root !== 'agents' && root !== 'workspace') || rest.length) return name
    const agent = agents.data?.find((a) => a.folder === folder)
    return agent ? agentName(agent) : name
  }
}

function TreeChildren({
  path,
  depth,
  open,
  loc,
  toggle,
  onOpen,
}: {
  path: string
  depth: number
  open: Set<string>
  loc: Location
  toggle: (p: string) => void
  onOpen: (l: Location) => void
}) {
  const q = useFiles(path)
  const labelOf = useFolderLabel()
  if (q.isLoading)
    return (
      <div className="py-1.5" style={{ paddingLeft: 12 + depth * 14 }}>
        <Spinner className="size-3.5 text-subtle-foreground" />
      </div>
    )
  const entries = q.data?.entries ?? []
  if (entries.length === 0)
    return (
      <p className="py-1 text-[12.5px] text-subtle-foreground" style={{ paddingLeft: 30 + depth * 14 }}>
        {q.error ? humanError(q.error) : 'Empty'}
      </p>
    )
  return (
    <ul>
      {entries.map((e) => (
        <li key={e.path}>
          <TreeRow
            depth={depth}
            icon={fileIcon(e)}
            label={labelOf(e.path, e.name)}
            title={e.name}
            dir={e.kind === 'dir'}
            expanded={open.has(e.path)}
            active={loc.path === e.path}
            onToggle={() => toggle(e.path)}
            onClick={() => {
              onOpen({ path: e.path, kind: e.kind })
              if (e.kind === 'dir' && !open.has(e.path)) toggle(e.path)
            }}
          />
          {e.kind === 'dir' && open.has(e.path) ? <TreeChildren path={e.path} depth={depth + 1} open={open} loc={loc} toggle={toggle} onOpen={onOpen} /> : null}
        </li>
      ))}
    </ul>
  )
}

function TreeRow({
  depth,
  icon: Icon,
  label,
  title,
  dir,
  expanded,
  active,
  dim,
  onToggle,
  onClick,
}: {
  depth: number
  icon: LucideIcon
  label: string
  title?: string
  dir: boolean
  expanded: boolean
  active: boolean
  dim?: boolean
  onToggle: () => void
  onClick: () => void
}) {
  return (
    <div
      className={cn(
        'group flex h-8 items-center rounded-lg pr-2 text-[13.5px] transition-colors',
        active ? 'bg-accent font-medium text-foreground' : 'text-foreground/85 hover:bg-accent/60',
        dim && 'opacity-55',
      )}
      style={{ paddingLeft: 2 + depth * 14 }}
      title={title}
    >
      {dir ? (
        <button
          type="button"
          tabIndex={-1}
          aria-label={expanded ? `Collapse ${label}` : `Expand ${label}`}
          onClick={onToggle}
          className="flex size-6 shrink-0 items-center justify-center rounded-md text-subtle-foreground hover:text-foreground"
        >
          <ChevronRight className={cn('size-3.5 transition-transform', expanded && 'rotate-90')} />
        </button>
      ) : (
        <span className="w-6 shrink-0" />
      )}
      <button type="button" onClick={onClick} className="flex min-w-0 flex-1 items-center gap-2 text-left outline-none focus-visible:underline">
        <Icon className={cn('size-4 shrink-0', depth === 0 ? 'text-brand' : 'text-muted-foreground')} strokeWidth={1.75} />
        <span className="truncate">{label}</span>
      </button>
    </div>
  )
}

// ── Breadcrumbs ─────────────────────────────────────────────────────────────

function Crumbs({ path, roots, onOpen }: { path: string; roots: FileRootInfo[]; onOpen: (l: Location) => void }) {
  const parts = path.split('/').filter(Boolean)
  const root = roots.find((r) => r.id === parts[0])
  const labelOf = useFolderLabel()
  const items = [
    { label: 'All files', path: '' },
    ...parts.map((p, i) => {
      const at = parts.slice(0, i + 1).join('/')
      return { label: i === 0 ? (root?.label ?? p) : labelOf(at, p), path: at }
    }),
  ]
  return (
    <ol className="flex min-w-0 items-center gap-0.5 overflow-x-auto text-[13px] whitespace-nowrap scrollbar-none" aria-label="Where you are">
      {items.map((it, i) => {
        const last = i === items.length - 1
        return (
          <li key={it.path} className="flex shrink-0 items-center gap-0.5">
            {i > 0 ? <ChevronRight className="size-3.5 text-subtle-foreground" /> : null}
            {last ? (
              <span className="px-1 font-medium text-foreground">{it.label}</span>
            ) : (
              <button type="button" onClick={() => onOpen({ path: it.path, kind: 'dir' })} className="rounded-md px-1 text-muted-foreground hover:bg-accent hover:text-foreground">
                {it.label}
              </button>
            )}
          </li>
        )
      })}
    </ol>
  )
}

// ── A folder ────────────────────────────────────────────────────────────────

function FolderView({ path, roots, onOpen }: { path: string; roots: FileRootInfo[]; onOpen: (l: Location, o?: { edit?: boolean }) => void }) {
  const qc = useQueryClient()
  const root = roots.find((r) => r.id === rootOf(path))
  const listing = useFiles(path)
  const [creating, setCreating] = useState<'file' | 'dir' | null>(null)
  const [renaming, setRenaming] = useState(false)
  const [trashing, setTrashing] = useState(false)
  const [emptying, setEmptying] = useState(false)
  const [dragging, setDragging] = useState(false)
  const upload = useUpload(path)
  const computer = useComputer()
  const writable = !!listing.data?.writable
  const isRoot = !!root && path === root.path
  const inTrash = inTrashOf(path, root)
  const isTrash = !!root && path === root.trashPath
  const trashItem = trashItemOf(path, root)

  const onDrop = (e: DragEvent) => {
    e.preventDefault()
    setDragging(false)
    if (writable && e.dataTransfer.files.length) void upload.send([...e.dataTransfer.files])
  }

  return (
    <div
      className="relative flex h-full flex-col"
      onDragOver={(e) => {
        if (!writable || !e.dataTransfer.types.includes('Files')) return
        e.preventDefault()
        setDragging(true)
      }}
      onDragLeave={(e) => e.currentTarget === e.target && setDragging(false)}
      onDrop={onDrop}
    >
      <div className="flex min-h-13 shrink-0 items-center gap-2 border-b px-3 py-2 sm:px-4">
        {path ? (
          <Button variant="quiet" size="icon-sm" className="md:hidden" aria-label="Up one folder" onClick={() => onOpen({ path: parentOf(path), kind: 'dir' })}>
            <ArrowLeft />
          </Button>
        ) : null}
        <div className="min-w-0 flex-1">
          <Crumbs path={path} roots={roots} onOpen={onOpen} />
        </div>
        {path && writable ? (
          <>
            <Button variant="outline" size="sm" onClick={upload.pick} loading={upload.busy}>
              {upload.busy ? null : <Upload />} <span className="max-sm:sr-only">Upload</span>
            </Button>
            <Menu
              trigger={
                <Button variant="quiet" size="icon-sm" aria-label="More">
                  <MoreHorizontal />
                </Button>
              }
              items={[
                { label: 'New file', icon: <FilePlus2 />, onSelect: () => setCreating('file') },
                { label: 'New folder', icon: <FolderPlus />, onSelect: () => setCreating('dir') },
                { label: 'Download as .tar.gz', icon: <Download />, onSelect: () => (location.href = api.fileRawUrl(path, true)) },
                !isRoot && { label: 'Rename', icon: <Pencil />, onSelect: () => setRenaming(true) },
                !isRoot && !inTrash && { label: 'Move to trash', icon: <Trash2 />, destructive: true, onSelect: () => setTrashing(true) },
              ]}
            />
          </>
        ) : isTrash ? (
          listing.data?.entries.length ? (
            <Button variant="outline" size="sm" onClick={() => setEmptying(true)}>
              <Trash2 /> <span className="max-sm:sr-only">Empty trash</span>
            </Button>
          ) : null
        ) : trashItem ? (
          <TrashItemActions path={path} onDone={onOpen} />
        ) : path ? (
          <a href={api.fileRawUrl(path, true)} aria-label="Download as .tar.gz" className={buttonVariants({ variant: 'quiet', size: 'icon-sm' })}>
            <Download />
          </a>
        ) : null}
      </div>
      {isTrash && listing.data?.entries.length ? (
        <p className="shrink-0 border-b bg-muted/40 px-4 py-2 text-[12.5px] text-muted-foreground">Open something to put it back where it was, or to delete it for good.</p>
      ) : null}

      <div className="min-h-0 flex-1 overflow-y-auto scrollbar-thin">
        {path === '' ? (
          <RootList roots={roots} onOpen={onOpen} />
        ) : root && !root.available ? (
          <Empty icon={<Code2 />} title={root.id === 'home' ? "The computer's home folder isn't reachable right now" : `${root.label} aren't reachable right now`} className="pt-16">
            {computer.data?.state === 'starting' ? 'The computer is waking up…' : (root.detail ?? 'The computer is off.')}
            <StartComputerButton status={computer.data} size="sm" className="mx-auto mt-3 flex" />
          </Empty>
        ) : listing.isLoading ? (
          <div className="space-y-2 p-4">
            <Skeleton className="h-9" />
            <Skeleton className="h-9" />
            <Skeleton className="h-9 w-2/3" />
          </div>
        ) : listing.error ? (
          <Empty title="Couldn't open this folder" className="pt-16">
            {humanError(listing.error)}
          </Empty>
        ) : (
          <>
            {listing.data!.entries.length === 0 ? (
              <Empty icon={<FolderOpen />} title={inTrash ? 'The trash is empty' : 'Nothing here yet'} className="pt-14">
                {writable && !inTrash ? 'Drop files here, or press Upload.' : null}
              </Empty>
            ) : (
              <ul className="divide-y">
                {listing.data!.entries.map((e) => (
                  <EntryRow key={e.path} entry={e} onOpen={() => onOpen({ path: e.path, kind: e.kind })} />
                ))}
              </ul>
            )}
            {listing.data!.truncated ? <p className="px-4 py-3 text-[12.5px] text-muted-foreground">Showing the first 2,000 items.</p> : null}
            {isRoot && root ? (
              <button
                type="button"
                onClick={() => onOpen({ path: root.trashPath, kind: 'dir' })}
                className="flex w-full items-center gap-2 border-t px-4 py-2.5 text-left text-[13px] text-muted-foreground hover:bg-accent/50 hover:text-foreground"
              >
                <Trash2 className="size-4" strokeWidth={1.75} /> Trash
                <span className="text-subtle-foreground">· things you or the assistants deleted here</span>
              </button>
            ) : null}
          </>
        )}
      </div>

      {dragging ? (
        <div className="pointer-events-none absolute inset-2 flex items-center justify-center rounded-xl border-2 border-dashed border-brand/60 bg-brand-soft/80 text-[14px] font-medium text-brand">
          Drop to upload here
        </div>
      ) : null}
      {upload.input}

      {creating ? (
        <NameDialog
          title={creating === 'file' ? 'New file' : 'New folder'}
          placeholder={creating === 'file' ? 'notes.md' : 'Folder name'}
          confirmLabel="Create"
          onClose={() => setCreating(null)}
          onSubmit={async (name) => {
            const entry = await api.createFile(`${path}/${name}`, creating)
            refreshAfterChange(qc, path)
            setCreating(null)
            onOpen({ path: entry.path, kind: entry.kind }, { edit: entry.kind === 'file' && entry.editable })
          }}
        />
      ) : null}
      {renaming ? <RenameDialog path={path} onClose={() => setRenaming(false)} onDone={(e) => onOpen({ path: e.path, kind: 'dir' })} /> : null}
      <TrashConfirm path={path} open={trashing} onOpenChange={setTrashing} onDone={() => onOpen({ path: parentOf(path), kind: 'dir' })} />
      {root ? <EmptyTrashConfirm root={root} open={emptying} onOpenChange={setEmptying} /> : null}
    </div>
  )
}

function RootList({ roots, onOpen }: { roots: FileRootInfo[]; onOpen: (l: Location) => void }) {
  const about: Record<FileRoot, string> = {
    agents: 'Each assistant’s instructions and memory',
    shared: 'What every assistant knows about you',
    files: 'Things sent, received and downloaded',
    workspace: 'Projects the assistants work on, in the computer',
    home: 'The computer’s Desktop, Documents, Downloads…',
  }
  return (
    <ul className="divide-y">
      {roots.map((r) => {
        const Icon = ROOT_ICON[r.id]
        return (
          <li key={r.id}>
            <button
              type="button"
              onClick={() => onOpen({ path: r.path, kind: 'dir' })}
              className={cn('flex w-full items-center gap-3 px-4 py-3 text-left transition-colors hover:bg-accent/60', !r.available && 'opacity-60')}
            >
              <span className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-muted text-brand">
                <Icon className="size-[18px]" strokeWidth={1.75} />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block text-[14.5px] font-medium">{r.label}</span>
                <span className="block truncate text-[12.5px] text-muted-foreground">{r.available ? about[r.id] : (r.detail ?? about[r.id])}</span>
              </span>
              <ChevronRight className="size-4 shrink-0 text-subtle-foreground" />
            </button>
          </li>
        )
      })}
    </ul>
  )
}

function EntryRow({ entry: e, onOpen }: { entry: FileEntry; onOpen: () => void }) {
  const Icon = fileIcon(e)
  const label = useFolderLabel()(e.path, e.name)
  return (
    <li>
      <button type="button" onClick={onOpen} className="flex w-full items-center gap-3 px-4 py-2.5 text-left transition-colors hover:bg-accent/60">
        <Icon className={cn('size-[18px] shrink-0', e.kind === 'dir' ? 'text-brand' : 'text-muted-foreground')} strokeWidth={1.75} />
        <span className="min-w-0 flex-1 truncate text-[14px]">
          {label}
          {label !== e.name ? <span className="text-[12.5px] text-subtle-foreground"> · {e.name}</span> : null}
        </span>
        <span className="hidden shrink-0 text-[12.5px] text-subtle-foreground tabular-nums sm:block">{e.kind === 'file' ? formatBytes(e.size) : ''}</span>
        <span className="min-w-20 shrink-0 text-right text-[12.5px] whitespace-nowrap text-subtle-foreground">{formatRelative(e.modifiedAt)}</span>
      </button>
    </li>
  )
}

// ── A file ──────────────────────────────────────────────────────────────────

type Mode = 'view' | 'edit' | 'history'

function FileView({
  path,
  roots,
  onOpen,
  guard,
  startEditing,
}: {
  path: string
  roots: FileRootInfo[]
  onOpen: (l: Location) => void
  guard: Guard
  startEditing: boolean
}) {
  const qc = useQueryClient()
  const parent = useFiles(parentOf(path))
  const entry = parent.data?.entries.find((e) => e.path === path)
  const root = roots.find((r) => r.id === rootOf(path))
  const textual = entry?.preview === 'markdown' || entry?.preview === 'text'
  const content = useQuery({ queryKey: keys.fileContent(path), queryFn: () => api.fileContent(path), enabled: textual, staleTime: 0 })
  const [mode, setMode] = useState<Mode>(startEditing ? 'edit' : 'view')
  const [md, setMd] = useState<'rendered' | 'raw'>(() => (readLocal(VIEW_KEY) === 'raw' ? 'raw' : 'rendered'))
  const [renaming, setRenaming] = useState(false)
  const [trashing, setTrashing] = useState(false)
  const writable = !!parent.data?.writable
  const canEdit = writable && !!entry?.editable && !!content.data
  const trashItem = trashItemOf(path, root)
  // a trashed file's history is under the path it had: open it there once it's put back
  const historyOn = !!root?.history && !trashItem

  if (parent.isLoading) return <Skeleton className="m-4 h-40" />
  if (!entry)
    return (
      <Empty title="This file isn't there anymore" className="pt-16">
        <Button variant="outline" size="sm" className="mt-3" onClick={() => onOpen({ path: parentOf(path), kind: 'dir' })}>
          Open its folder
        </Button>
      </Empty>
    )

  const raw = api.fileRawUrl(path)
  return (
    <div className="flex h-full flex-col">
      <div className="flex min-h-13 shrink-0 flex-wrap items-center gap-x-2 gap-y-1 border-b px-3 py-2 sm:px-4">
        <Button variant="quiet" size="icon-sm" aria-label="Back to the folder" onClick={() => (mode === 'view' ? onOpen({ path: parentOf(path), kind: 'dir' }) : guard(() => setMode('view')))}>
          <ArrowLeft />
        </Button>
        <div className="min-w-0 flex-1">
          <p className="truncate text-[14px] font-medium" title={entry.path}>
            {trashItem ? untrashed(entry.name) : entry.name}
          </p>
          <p className="truncate text-[12px] text-muted-foreground">
            {mode === 'history' ? 'History' : `${formatBytes(entry.size)} · ${formatRelative(entry.modifiedAt)}`}
            <span className="max-sm:hidden"> · {root?.label}</span>
          </p>
        </div>
        {mode === 'view' ? (
          <div className="flex items-center gap-1">
            {entry.preview === 'markdown' && content.data && !trashItem ? (
              <Segmented
                aria-label="Show as"
                value={md}
                onChange={(v) => {
                  setMd(v)
                  writeLocal(VIEW_KEY, v === 'raw' ? 'raw' : null)
                }}
                options={[
                  { value: 'rendered', label: 'Read' },
                  { value: 'raw', label: 'Raw' },
                ]}
                className="mr-1 [&_button]:h-7 [&_button]:px-2.5 [&_button]:text-[12.5px]"
              />
            ) : null}
            {canEdit ? (
              <Button variant="outline" size="sm" onClick={() => setMode('edit')}>
                <Pencil /> <span className="max-sm:sr-only">Edit</span>
              </Button>
            ) : null}
            {historyOn ? (
              <Button variant="quiet" size="icon-sm" aria-label="History" title="History" onClick={() => setMode('history')}>
                <History />
              </Button>
            ) : null}
            {trashItem ? <TrashItemActions path={path} onDone={onOpen} /> : null}
            <Menu
              trigger={
                <Button variant="quiet" size="icon-sm" aria-label="More">
                  <MoreHorizontal />
                </Button>
              }
              items={[
                { label: 'Download', icon: <Download />, onSelect: () => (location.href = api.fileRawUrl(path, true)) },
                writable && { label: 'Rename', icon: <Pencil />, onSelect: () => setRenaming(true) },
                writable && { label: 'Move to trash', icon: <Trash2 />, destructive: true, onSelect: () => setTrashing(true) },
              ]}
            />
          </div>
        ) : null}
      </div>

      <div className="relative min-h-0 flex-1">
        {mode === 'history' ? (
          <FileHistoryView path={path} onReverted={() => (refreshAfterChange(qc, path, parentOf(path)), setMode('view'))} />
        ) : mode === 'edit' && content.data ? (
          <Editor
            path={path}
            initial={content.data.content}
            modifiedAt={content.data.entry.modifiedAt}
            onCancel={() => guard(() => setMode('view'))}
            onSaved={() => {
              refreshAfterChange(qc, path, parentOf(path))
              setMode('view')
            }}
          />
        ) : textual ? (
          content.isLoading ? (
            <div className="flex h-full items-center justify-center text-muted-foreground">
              <Spinner />
            </div>
          ) : content.error ? (
            <NoPreview path={path} why={humanError(content.error)} />
          ) : entry.preview === 'markdown' && md === 'rendered' ? (
            <div className="h-full overflow-y-auto px-5 py-4 scrollbar-thin sm:px-7 sm:py-6">
              <Markdown text={content.data!.content} className="mx-auto max-w-[72ch] text-[14.5px]" />
            </div>
          ) : (
            <pre className="h-full overflow-auto px-4 py-3 font-mono text-[12.5px] leading-relaxed whitespace-pre-wrap break-words scrollbar-thin sm:px-5">
              {content.data!.content}
            </pre>
          )
        ) : entry.preview === 'image' ? (
          <div className="flex h-full items-center justify-center overflow-auto bg-[repeating-conic-gradient(var(--muted)_0_25%,transparent_0_50%)] bg-[length:20px_20px] p-4">
            <img src={raw} alt={entry.name} className="max-h-full max-w-full rounded-lg object-contain shadow-soft" />
          </div>
        ) : entry.preview === 'pdf' ? (
          <iframe src={raw} title={entry.name} className="absolute inset-0 size-full border-0 bg-muted" />
        ) : (
          <NoPreview path={path} why="There's no preview for this kind of file." />
        )}
      </div>

      {renaming ? <RenameDialog path={path} onClose={() => setRenaming(false)} onDone={(e) => onOpen({ path: e.path, kind: 'file' })} /> : null}
      <TrashConfirm path={path} open={trashing} onOpenChange={setTrashing} onDone={() => onOpen({ path: parentOf(path), kind: 'dir' })} />
    </div>
  )
}

function NoPreview({ path, why }: { path: string; why: string }) {
  return (
    <Empty icon={<File />} title={why} className="pt-16">
      <a href={api.fileRawUrl(path, true)} className={cn(buttonVariants({ variant: 'outline', size: 'sm' }), 'mt-3')}>
        <Download /> Download
      </a>
    </Empty>
  )
}

function Editor({
  path,
  initial,
  modifiedAt,
  onCancel,
  onSaved,
}: {
  path: string
  initial: string
  modifiedAt: string | null
  onCancel: () => void
  onSaved: () => void
}) {
  const [text, setText] = useState(initial)
  const [saving, setSaving] = useState(false)
  const dirty = text !== initial
  // leaving with unsaved text asks first (here, the Computer tabs, closing the page)
  useEffect(() => setUnsaved(dirty ? nameOf(path) : null), [dirty, path])
  useEffect(() => () => setUnsaved(null), [])
  const save = async () => {
    setSaving(true)
    try {
      await api.saveFile(path, text, modifiedAt)
      setUnsaved(null)
      toast.success('Saved.')
      onSaved()
    } catch (e) {
      toast.error(e instanceof ApiError && e.status === 409 ? 'It changed while you were editing. Copy your text, then open the file again.' : humanError(e))
    } finally {
      setSaving(false)
    }
  }
  return (
    <div className="flex h-full flex-col">
      <textarea
        aria-label={`Edit ${nameOf(path)}`}
        value={text}
        autoFocus
        spellCheck={/\.(md|txt)$/i.test(path)}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if ((e.metaKey || e.ctrlKey) && e.key === 's') {
            e.preventDefault()
            if (dirty) void save()
          }
        }}
        className="min-h-0 flex-1 resize-none bg-transparent px-4 py-3 font-mono text-[16px] leading-relaxed outline-none sm:px-5 sm:text-[13px]"
      />
      <div className="flex shrink-0 items-center justify-end gap-2 border-t px-3 py-2.5 sm:px-4">
        <span className="mr-auto text-[12.5px] text-subtle-foreground max-sm:hidden">⌘S saves</span>
        <Button variant="ghost" size="sm" onClick={onCancel} disabled={saving}>
          Cancel
        </Button>
        <Button size="sm" onClick={save} loading={saving} disabled={!dirty}>
          Save
        </Button>
      </div>
    </div>
  )
}

// ── Dialogs and uploads ─────────────────────────────────────────────────────

function NameDialog({
  title,
  initial = '',
  placeholder,
  confirmLabel,
  onClose,
  onSubmit,
}: {
  title: string
  initial?: string
  placeholder?: string
  confirmLabel: string
  onClose: () => void
  onSubmit: (name: string) => Promise<void>
}) {
  const [name, setName] = useState(initial)
  const [busy, setBusy] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  const clean = name.trim()
  const valid = !!clean && !clean.includes('/') && clean !== '.' && clean !== '..' && clean !== initial
  useEffect(() => {
    // select the name without its extension, like Finder
    const el = input.current
    if (el && initial) {
      const dot = initial.lastIndexOf('.')
      el.setSelectionRange(0, dot > 0 ? dot : initial.length)
    }
  }, [initial])
  const submit = async () => {
    if (!valid) return
    setBusy(true)
    try {
      await onSubmit(clean)
    } catch (e) {
      toast.error(humanError(e))
      setBusy(false)
    }
  }
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={title}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={submit} loading={busy} disabled={!valid}>
            {confirmLabel}
          </Button>
        </>
      }
    >
      <Label htmlFor="file-name">Name</Label>
      <Input
        ref={input}
        id="file-name"
        autoFocus
        value={name}
        placeholder={placeholder}
        onChange={(e) => setName(e.target.value)}
        onKeyDown={(e) => e.key === 'Enter' && void submit()}
        autoCapitalize="off"
        autoCorrect="off"
        spellCheck={false}
      />
    </Dialog>
  )
}

function RenameDialog({ path, onClose, onDone }: { path: string; onClose: () => void; onDone: (e: FileEntry) => void }) {
  const qc = useQueryClient()
  return (
    <NameDialog
      title="Rename"
      initial={nameOf(path)}
      confirmLabel="Rename"
      onClose={onClose}
      onSubmit={async (name) => {
        const entry = await api.renameFile(path, `${parentOf(path)}/${name}`)
        onClose()
        onDone(entry)
        forget(qc, path)
        refreshAfterChange(qc, parentOf(path))
      }}
    />
  )
}

function TrashConfirm({ path, open, onOpenChange, onDone }: { path: string; open: boolean; onOpenChange: (o: boolean) => void; onDone: () => void }) {
  const qc = useQueryClient()
  const [busy, setBusy] = useState(false)
  return (
    <Confirm
      open={open}
      onOpenChange={onOpenChange}
      title={`Move “${nameOf(path)}” to the trash?`}
      description="It isn't gone for good: open the Trash to put it back."
      confirmLabel="Move to trash"
      destructive
      loading={busy}
      onConfirm={async () => {
        setBusy(true)
        try {
          await api.deleteFile(path)
          toast('Moved to the trash.')
          onOpenChange(false)
          onDone()
          forget(qc, path)
          refreshAfterChange(qc, parentOf(path))
        } catch (e) {
          toast.error(humanError(e))
        } finally {
          setBusy(false)
        }
      }}
    />
  )
}

/** Put back · Delete for good, for something right in a trash. */
function TrashItemActions({ path, onDone }: { path: string; onDone: (l: Location) => void }) {
  const qc = useQueryClient()
  const [busy, setBusy] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const putBack = async () => {
    setBusy(true)
    try {
      const e = await api.restoreFile(path)
      toast.success(`Put back in ${parentOf(e.path).split('/').slice(1).join('/') || 'the top folder'}.`)
      forget(qc, path)
      refreshAfterChange(qc, parentOf(path), parentOf(e.path))
      onDone({ path: e.path, kind: e.kind })
    } catch (e) {
      toast.error(humanError(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <>
      <Button variant="outline" size="sm" onClick={putBack} loading={busy}>
        {busy ? null : <Undo2 />} Put back
      </Button>
      <Button variant="quiet" size="icon-sm" aria-label="Delete for good" title="Delete for good" onClick={() => setDeleting(true)}>
        <Trash2 />
      </Button>
      <Confirm
        open={deleting}
        onOpenChange={setDeleting}
        title={`Delete “${untrashed(nameOf(path))}” for good?`}
        description="It can't be brought back after this."
        confirmLabel="Delete for good"
        destructive
        onConfirm={async () => {
          try {
            await api.deleteFile(path)
            setDeleting(false)
            forget(qc, path)
            refreshAfterChange(qc, parentOf(path))
            onDone({ path: parentOf(path), kind: 'dir' })
          } catch (e) {
            toast.error(humanError(e))
          }
        }}
      />
    </>
  )
}

function EmptyTrashConfirm({ root, open, onOpenChange }: { root: FileRootInfo; open: boolean; onOpenChange: (o: boolean) => void }) {
  const qc = useQueryClient()
  const [busy, setBusy] = useState(false)
  return (
    <Confirm
      open={open}
      onOpenChange={onOpenChange}
      title={`Empty the trash of ${root.label}?`}
      description="Everything in it is deleted for good."
      confirmLabel="Empty trash"
      destructive
      loading={busy}
      onConfirm={async () => {
        setBusy(true)
        try {
          await api.emptyTrash(root.id)
          toast('The trash is empty.')
          onOpenChange(false)
          refreshAfterChange(qc, root.trashPath)
        } catch (e) {
          toast.error(humanError(e))
        } finally {
          setBusy(false)
        }
      }}
    />
  )
}

/** A hidden file picker plus the upload itself (also used by drag and drop). */
function useUpload(dir: string): { pick: () => void; send: (files: File[]) => Promise<void>; busy: boolean; input: ReactNode } {
  const qc = useQueryClient()
  const ref = useRef<HTMLInputElement>(null)
  const [busy, setBusy] = useState(false)
  const send = async (files: File[]) => {
    const big = files.filter((f) => f.size > MAX_UPLOAD)
    const ok = files.filter((f) => f.size <= MAX_UPLOAD)
    if (big.length) toast.error(`${big.map((f) => f.name).join(', ')} ${big.length === 1 ? 'is' : 'are'} over 25 MB.`)
    if (!ok.length) return
    setBusy(true)
    try {
      const done = await api.uploadFiles(dir, ok)
      refreshAfterChange(qc, dir)
      toast.success(done.length === 1 ? `Uploaded ${done[0].name}.` : `Uploaded ${done.length} files.`)
    } catch (e) {
      toast.error(humanError(e))
    } finally {
      setBusy(false)
    }
  }
  const input = useMemo(
    () => (
      <input
        ref={ref}
        type="file"
        multiple
        hidden
        onChange={(e) => {
          const list = [...(e.target.files ?? [])]
          e.target.value = ''
          if (list.length) void send(list)
        }}
      />
    ),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [dir],
  )
  return { pick: () => ref.current?.click(), send, busy, input }
}
