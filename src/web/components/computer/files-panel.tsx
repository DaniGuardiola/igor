// One tree over igor's folders: Assistants (agents/), Shared, Files, and the Workspaces and home folder in the computer.
// View, edit, upload, download, rename and trash; per-file history with diffs for agents/ and shared/.
import { useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query'
import { useLocation, useNavigate, useRouter, type HistoryState } from '@tanstack/react-router'
import {
  ArrowLeft,
  Bot,
  ChevronRight,
  Code2,
  Code,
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
  MessageCircle,
  Image as ImageIcon,
  Monitor,
  MoreHorizontal,
  Pencil,
  Share2,
  Trash2,
  Upload,
  type LucideIcon,
} from 'lucide-react'
import { useEffect, useMemo, useRef, useState, type DragEvent, type KeyboardEvent, type ReactNode } from 'react'
import { toast } from 'sonner'
import type { FileContent, FileEntry, FileListing, FileRoot, FileRootInfo } from '@shared/types'
import { Markdown } from '@web/components/chat/markdown'
import { AgentAvatar } from '@web/components/ui/avatar'
import { Button, buttonVariants } from '@web/components/ui/button'
import { UNSAVED } from '@web/components/shell/unsaved-guard'
import { Confirm, Dialog } from '@web/components/ui/dialog'
import { Input, Label } from '@web/components/ui/input'
import { Menu } from '@web/components/ui/menu'
import { Empty, LoadError, Skeleton } from '@web/components/ui/misc'
import { Spinner } from '@web/components/ui/spinner'
import { Tooltip } from '@web/components/ui/tooltip'
import { api, ApiError, humanError } from '@client/api'
import { keys, useAgents, useComputer, useFileRoots, useFiles } from '@client/queries'
import { forgetUnsaved, hasUnsaved, useUnsaved } from '@web/lib/unsaved'
import { cn, formatBytes, formatRelative } from '@client/format'
import { readLocal, writeLocal } from '@web/lib/storage'
import { useMedia } from '@web/lib/media'
import { computerTitle } from '@client/computer'
import { StartComputerButton } from './computer-setup'
import { FileHistoryView } from './file-history'

const MAX_UPLOAD = 25 * 1024 * 1024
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

/** A folder ("" = the roots) or a file. */
interface Location {
  path: string
  kind: 'dir' | 'file'
}

declare module '@tanstack/react-router' {
  interface HistoryState {
    /** the folder this was opened from: going up is going back there */
    from?: string
  }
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

/** Something new: its folder has it from now on, not only once it has been read again. */
function addToFolder(qc: QueryClient, entry: FileEntry) {
  qc.setQueryData<FileListing>(keys.files(parentOf(entry.path)), (d) => d && { ...d, entries: [...d.entries.filter((e) => e.path !== entry.path), entry] })
}

/** A path that moved away: drop what was cached for it once nothing shows it any more. Before, it would be asked for again. */
function forget(qc: QueryClient, path: string) {
  const all = [keys.files(path), keys.fileContent(path), keys.fileHistory(path)]
  const drop = () => {
    for (const queryKey of all) qc.removeQueries({ queryKey, type: 'inactive' })
    return !all.some((queryKey) => qc.getQueryState(queryKey))
  }
  if (drop()) return
  const stop = qc.getQueryCache().subscribe((e) => e.type === 'observerRemoved' && drop() && stop())
}

/** `path`: the folder or file it shows. It's the page's address, so Back goes to the one before. `history`: what it was, not what it is. */
export function FilesPanel({ path: asked, history = false }: { path: string; history?: boolean }) {
  const hasTree = useMedia('(width >= 48rem)')
  // the tree has the roots already
  const path = asked || (hasTree ? 'files' : '')
  const navigate = useNavigate({ from: '/computer' })
  const router = useRouter()
  const from = useLocation({ select: (l) => (l.state as HistoryState).from })
  const roots = useFileRoots()
  // what it is, its folder knows (that's where it was opened, so mostly this is here already)
  const parent = useFiles(parentOf(path))
  const entry = parent.data?.entries.find((e) => e.path === path)
  const [edit, setEdit] = useState<string | null>(null)

  const show = (to: string, replace = false) => void navigate({ search: (s) => ({ ...s, tab: 'files', path: to || undefined, history: undefined }), state: replace ? true : { from: path }, replace })
  const open = (to: Location, o: { edit?: boolean } = {}) => {
    setEdit(o.edit ? to.path : null)
    if (to.path !== path) show(to.path)
  }
  const up = () => (from === parentOf(path) ? router.history.back() : show(parentOf(path), true))

  if (roots.error) return <LoadError text={humanError(roots.error)} onRetry={() => void roots.refetch()} loading={roots.isFetching} className="h-full justify-center" />
  if (!roots.data) return <Skeleton className="h-full rounded-2xl" />

  const root = roots.data.find((r) => r.id === rootOf(path))
  // a trash isn't listed in its root
  const known = !path || !root || path === root.path || path === root.trashPath || !root.available
  const kind = known ? 'dir' : parent.isLoading ? null : (entry?.kind ?? 'file')
  const place = { path, roots: roots.data, onOpen: open, onUp: up, onMoved: (to: string) => show(to, true) }
  return (
    <div className="grid h-full min-h-0 gap-3 md:grid-cols-[minmax(220px,280px)_minmax(0,1fr)]">
      <Tree roots={roots.data} path={path} kind={kind} onOpen={open} />
      <div className={cn('min-h-0 overflow-hidden bg-card md:rounded-2xl md:border md:shadow-soft', kind !== 'file' && 'rounded-2xl border shadow-soft')}>
        {kind === 'dir' ? (
          <FolderView key={path} {...place} />
        ) : kind === 'file' ? (
          <FileView key={path} {...place} entry={entry} startIn={edit === path ? 'edit' : history ? 'history' : 'view'} />
        ) : (
          <Spinner className="mx-auto mt-16 size-5 text-muted-foreground" />
        )}
      </div>
    </div>
  )
}

interface PlaceProps {
  path: string
  roots: FileRootInfo[]
  onOpen: (to: Location, o?: { edit?: boolean }) => void
  /** to the folder it's in */
  onUp: () => void
  /** what is shown is somewhere else now */
  onMoved: (to: string) => void
}

// ── Tree (desktop) ──────────────────────────────────────────────────────────

/** One stop for Tab: up and down go from row to row, right and left open and close a folder (or go into and out of it), Enter shows it. */
function Tree({ roots, path, kind, onOpen }: { roots: FileRootInfo[]; path: string; kind: Location['kind'] | null; onOpen: (l: Location) => void }) {
  const [open, setOpen] = useState<Set<string>>(() => new Set())
  // where Tab goes in: the row it left, else the one that's shown, else the first
  const [last, setLast] = useState<string | null>(null)
  const root = roots.find((r) => r.id === rootOf(path))
  const stop = last ?? (root && !inTrashOf(path, root) ? path : (root ?? roots[0])?.path)
  // keep the way to where you are open
  useEffect(() => {
    setLast(null)
    const parts = path.split('/').filter(Boolean)
    const upTo = kind === 'dir' ? parts.length : parts.length - 1
    setOpen((s) => {
      const next = new Set(s)
      for (let i = 1; i <= upTo; i++) next.add(parts.slice(0, i).join('/'))
      return next
    })
  }, [path, kind])
  const toggle = (p: string) => {
    if (open.has(p) && stop?.startsWith(`${p}/`)) setLast(p)
    setOpen((s) => {
      const next = new Set(s)
      if (!next.delete(p)) next.add(p)
      return next
    })
  }
  const onKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    const rows = [...e.currentTarget.querySelectorAll<HTMLElement>('[role=treeitem]')]
    const row = rows.find((r) => r === e.target)
    if (!row || e.metaKey || e.ctrlKey || e.altKey) return
    const at = rows.indexOf(row)
    const expanded = row.getAttribute('aria-expanded')
    const level = (r: HTMLElement) => Number(r.ariaLevel)
    const go: Record<string, () => void> = {
      ArrowDown: () => rows[at + 1]?.focus(),
      ArrowUp: () => rows[at - 1]?.focus(),
      Home: () => rows[0].focus(),
      End: () => rows.at(-1)!.focus(),
      ArrowRight: () => (expanded === 'false' ? toggle(row.dataset.path!) : expanded && rows[at + 1] && level(rows[at + 1]) > level(row) ? rows[at + 1].focus() : undefined),
      ArrowLeft: () =>
        expanded === 'true'
          ? toggle(row.dataset.path!)
          : rows
              .slice(0, at)
              .findLast((r) => level(r) < level(row))
              ?.focus(),
      Enter: () => row.click(),
      ' ': () => row.click(),
    }
    if (!go[e.key]) return
    e.preventDefault()
    go[e.key]()
  }
  const shared = { open, shown: path, stop, toggle, onOpen }
  return (
    <div
      role="tree"
      aria-label="Folders"
      onKeyDown={onKeyDown}
      onFocus={(e) => setLast((e.target as HTMLElement).dataset.path ?? null)}
      className="hidden min-h-0 overflow-y-auto rounded-2xl border bg-card p-1.5 shadow-soft scrollbar-thin md:block"
    >
      {roots.map((r) => (
        <TreeRow key={r.id} {...shared} depth={0} path={r.path} kind="dir" icon={ROOT_ICON[r.id]} label={r.label} title={r.absPath} dim={!r.available} />
      ))}
    </div>
  )
}

/** An assistant's folder goes by the assistant's name (a chat-made one is "assistant-x1y2z3" on disk). */
function useFolderLabel(): (path: string, name: string) => string {
  const agents = useAgents()
  return (path, name) => {
    const [root, folder, ...rest] = path.split('/')
    if ((root !== 'agents' && root !== 'workspace') || rest.length) return name
    const agent = agents.data?.find((a) => a.folder === folder)
    return agent ? agent.name : name
  }
}

interface TreeProps {
  open: Set<string>
  shown: string
  stop: string | undefined
  toggle: (p: string) => void
  onOpen: (l: Location) => void
}

function TreeChildren({ path, depth, ...tree }: TreeProps & { path: string; depth: number }) {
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
  return entries.map((e) => <TreeRow key={e.path} {...tree} depth={depth} path={e.path} kind={e.kind} icon={fileIcon(e)} label={labelOf(e.path, e.name)} title={e.name} />)
}

function TreeRow({ depth, path, kind, icon: Icon, label, title, dim, ...tree }: TreeProps & Location & { depth: number; icon: LucideIcon; label: string; title?: string; dim?: boolean }) {
  const { open, shown, stop, toggle, onOpen } = tree
  const dir = kind === 'dir'
  const expanded = dir && open.has(path)
  return (
    <>
      <div
        role="treeitem"
        aria-level={depth + 1}
        aria-expanded={dir ? expanded : undefined}
        aria-selected={shown === path}
        tabIndex={stop === path ? 0 : -1}
        data-path={path}
        onClick={() => {
          onOpen({ path, kind })
          if (dir && !expanded) toggle(path)
        }}
        className={cn(
          'flex h-8 cursor-default items-center rounded-lg pr-2 text-[13.5px] transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset pointer-coarse:h-11',
          shown === path ? 'bg-accent font-medium text-foreground' : 'text-foreground/85 hover:bg-accent/60',
          dim && 'opacity-55',
        )}
        style={{ paddingLeft: 2 + depth * 14 }}
        title={title}
      >
        {/* the arrow keys do the same */}
        <span
          aria-hidden="true"
          onClick={(e) => {
            if (!dir) return
            e.stopPropagation()
            toggle(path)
          }}
          className="flex h-full w-6 shrink-0 items-center justify-center text-subtle-foreground hover:text-foreground pointer-coarse:w-9"
        >
          {dir ? <ChevronRight className={cn('size-3.5 transition-transform motion-reduce:transition-none', expanded && 'rotate-90')} /> : null}
        </span>
        <Icon className="mr-2 size-4 shrink-0 text-muted-foreground" strokeWidth={1.75} />
        <span className="truncate">{label}</span>
      </div>
      {expanded && !dim ? <TreeChildren {...tree} path={path} depth={depth + 1} /> : null}
    </>
  )
}

// ── Breadcrumbs ─────────────────────────────────────────────────────────────

function Crumbs({ path, roots, onOpen }: { path: string; roots: FileRootInfo[]; onOpen: (l: Location) => void }) {
  const parts = path.split('/').filter(Boolean)
  const root = roots.find((r) => r.id === parts[0])
  const labelOf = useFolderLabel()
  const row = useRef<HTMLOListElement>(null)
  // where you are is at its end, also after the buttons beside it took some room
  useEffect(() => {
    row.current!.scrollLeft = row.current!.scrollWidth
  })
  const items = [
    { label: 'All files', path: '' },
    ...parts.map((p, i) => {
      const at = parts.slice(0, i + 1).join('/')
      return { label: at === root?.trashPath ? 'Trash' : i === 0 ? (root?.label ?? p) : trashItemOf(at, root) ? untrashed(p) : labelOf(at, p), path: at }
    }),
  ]
  return (
    <ol ref={row} className="flex min-w-0 items-center gap-0.5 overflow-x-auto text-[13px] whitespace-nowrap scrollbar-none" aria-label="Where you are">
      {items.map((it, i) => {
        const last = i === items.length - 1
        return (
          <li key={it.path} className={cn('flex shrink-0 items-center gap-0.5', i === 0 && 'md:hidden')}>
            {i > 0 ? <ChevronRight className={cn('size-3.5 text-subtle-foreground', i === 1 && 'md:hidden')} /> : null}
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

function FolderView({ path, roots, onOpen, onUp, onMoved }: PlaceProps) {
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
          <Button variant="quiet" size="icon-sm" className="md:hidden" aria-label="Up one folder" onClick={onUp}>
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
              Empty trash
            </Button>
          ) : null
        ) : trashItem ? (
          <TrashItemActions path={path} name={untrashed(nameOf(path))} onPutBack={onMoved} onDeleted={onUp} />
        ) : path && root?.available ? (
          <Tooltip label="Download as .tar.gz">
            <a href={api.fileRawUrl(path, true)} aria-label="Download as .tar.gz" className={buttonVariants({ variant: 'quiet', size: 'icon-sm' })}>
              <Download />
            </a>
          </Tooltip>
        ) : null}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto scrollbar-thin">
        {path === '' ? (
          <RootList roots={roots} onOpen={onOpen} />
        ) : root && !root.available ? (
          <Empty icon={<Monitor />} title={computerTitle(computer.data)} className="h-full justify-center">
            {computer.data?.failed ? computer.data.detail : null}
            <div className="mt-3">
              <StartComputerButton status={computer.data} />
            </div>
          </Empty>
        ) : listing.isLoading ? (
          <div className="space-y-2 p-4">
            <Skeleton className="h-9" />
            <Skeleton className="h-9" />
            <Skeleton className="h-9 w-2/3" />
          </div>
        ) : listing.error ? (
          <LoadError text={humanError(listing.error)} onRetry={() => void listing.refetch()} loading={listing.isFetching} className="h-full justify-center" />
        ) : (
          <>
            {listing.data!.entries.length === 0 ? (
              <Empty icon={<FolderOpen />} title={inTrash ? 'The trash is empty' : 'Nothing here yet'} className="pt-14" />
            ) : (
              <ul className="divide-y">
                {listing.data!.entries.map((e) => (
                  <EntryRow key={e.path} entry={e} trashed={isTrash} onOpen={() => onOpen({ path: e.path, kind: e.kind })} />
                ))}
              </ul>
            )}
            {listing.data!.truncated ? <p className="px-4 py-3 text-[12.5px] text-muted-foreground">Showing the first 2,000 items.</p> : null}
            {isRoot && root ? (
              <button
                type="button"
                onClick={() => onOpen({ path: root.trashPath, kind: 'dir' })}
                className="flex w-full items-center gap-2 border-t px-4 py-2.5 text-left text-[13px] text-muted-foreground outline-none hover:bg-accent/50 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset pointer-coarse:py-3.5"
              >
                <Trash2 className="size-4" strokeWidth={1.75} /> Trash
              </button>
            ) : null}
          </>
        )}
      </div>

      {dragging ? (
        <div className="pointer-events-none absolute inset-2 flex items-center justify-center rounded-xl border-2 border-dashed border-brand/60 bg-brand-soft/80 text-[14px] font-medium text-brand-text">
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
            addToFolder(qc, entry)
            refreshAfterChange(qc, path)
            setCreating(null)
            onOpen({ path: entry.path, kind: entry.kind }, { edit: entry.kind === 'file' && entry.editable })
          }}
        />
      ) : null}
      {renaming ? <RenameDialog path={path} onClose={() => setRenaming(false)} onDone={(e) => onMoved(e.path)} /> : null}
      <TrashConfirm path={path} open={trashing} onOpenChange={setTrashing} onDone={onUp} />
      {root ? <EmptyTrashConfirm root={root} open={emptying} onOpenChange={setEmptying} /> : null}
    </div>
  )
}

function RootList({ roots, onOpen }: { roots: FileRootInfo[]; onOpen: (l: Location) => void }) {
  return (
    <ul className="divide-y">
      {roots.map((r) => {
        const Icon = ROOT_ICON[r.id]
        return (
          <li key={r.id}>
            <button type="button" onClick={() => onOpen({ path: r.path, kind: 'dir' })} className={cn(ROW, 'gap-3 px-4 py-3', !r.available && 'opacity-60')}>
              <span className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-muted text-muted-foreground">
                <Icon className="size-[18px]" strokeWidth={1.75} />
              </span>
              <span className="min-w-0 flex-1 truncate text-[14.5px] font-medium">{r.label}</span>
              <ChevronRight className="size-4 shrink-0 text-subtle-foreground" />
            </button>
          </li>
        )
      })}
    </ul>
  )
}

const ROW = 'flex w-full items-center text-left transition-colors outline-none hover:bg-accent/60 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset'

/** `trashed`: it can be put back, or deleted for good, right from its row */
function EntryRow({ entry: e, trashed, onOpen }: { entry: FileEntry; trashed: boolean; onOpen: () => void }) {
  const Icon = fileIcon(e)
  const agent = useAgents().data?.find((a) => a.id === e.chat?.agentId)
  const name = useFolderLabel()(e.path, e.name)
  const label = trashed ? untrashed(e.name) : name
  return (
    <li className="flex items-center">
      <button type="button" onClick={onOpen} className={cn(ROW, 'min-w-0 flex-1 gap-3 px-4 py-2.5 pointer-coarse:min-h-12')}>
        <Icon className="size-[18px] shrink-0 text-muted-foreground" strokeWidth={1.75} />
        <span className="min-w-0 flex-1 truncate text-[14px]">
          {label}
          {!trashed && label !== e.name ? <span className="text-[12.5px] text-subtle-foreground"> · {e.name}</span> : null}
        </span>
        {agent ? <AgentAvatar name={agent.name} src={agent.avatar} size={20} /> : null}
        {trashed ? null : (
          <>
            <span className="hidden shrink-0 text-[12.5px] text-subtle-foreground tabular-nums sm:block">{e.kind === 'file' ? formatBytes(e.size) : ''}</span>
            <span className="min-w-20 shrink-0 text-right text-[12.5px] whitespace-nowrap text-subtle-foreground">{formatRelative(e.modifiedAt)}</span>
          </>
        )}
      </button>
      {trashed ? (
        <span className="flex shrink-0 items-center gap-1 pr-3">
          <TrashItemActions path={e.path} name={label} />
        </span>
      ) : null}
    </li>
  )
}

// ── A file ──────────────────────────────────────────────────────────────────

type Mode = 'view' | 'edit' | 'history'

function FileView({ path, roots, entry, onUp, onMoved, startIn }: PlaceProps & { entry: FileEntry | undefined; startIn: Mode }) {
  const qc = useQueryClient()
  const root = roots.find((r) => r.id === rootOf(path))
  const writable = !!useFiles(parentOf(path)).data?.writable
  const textual = entry?.preview === 'markdown' || entry?.preview === 'text'
  const content = useQuery({ queryKey: keys.fileContent(path), queryFn: () => api.fileContent(path), enabled: textual, staleTime: 0 })
  const [mode, setMode] = useState(startIn)
  const [raw, setRaw] = useState(() => readLocal(VIEW_KEY) === 'raw')
  const [renaming, setRenaming] = useState(false)
  const [trashing, setTrashing] = useState(false)
  const [leaving, setLeaving] = useState(false)
  // on a phone it's the whole page
  const whole = useMedia('(width < 48rem)')
  const trashItem = trashItemOf(path, root)
  const markdown = entry?.preview === 'markdown'
  // the address doesn't change here: UnsavedGuard asks for everything else
  const stopEditing = () => (hasUnsaved() ? setLeaving(true) : setMode('view'))

  const at = entry?.name ?? nameOf(path)
  const name = trashItem ? untrashed(at) : at
  const navigate = useNavigate()
  const agent = useAgents().data?.find((a) => a.id === entry?.chat?.agentId)
  const message = entry?.chat?.messageId
  return (
    <div className="flex h-full flex-col" data-file>
      <header className="shrink-0 border-b max-md:pt-safe">
        <div className={cn('flex min-h-14 items-center gap-2 px-2 py-2 md:min-h-13 md:px-3', whole && 'top-bar')}>
          <Button variant="quiet" size="icon" aria-label="Back" onClick={mode === 'edit' ? stopEditing : mode === 'history' ? () => setMode('view') : onUp}>
            <ArrowLeft strokeWidth={1.75} />
          </Button>
          <div className="min-w-0 flex-1">
            <h2 className="text-[14.5px] leading-snug font-medium break-words" title={path}>
              {name}
            </h2>
            {mode === 'history' ? <p className="text-[12px] text-muted-foreground">History</p> : null}
          </div>
          {entry && mode === 'view' ? (
            <div className="flex shrink-0 items-center gap-1">
              {trashItem ? (
                <TrashItemActions path={path} name={name} onPutBack={onMoved} onDeleted={onUp} />
              ) : writable && entry.editable && content.data ? (
                <Button variant="outline" size="sm" onClick={() => setMode('edit')}>
                  Edit
                </Button>
              ) : null}
              <Menu
                trigger={
                  <Button variant="quiet" size="icon" aria-label="More">
                    <MoreHorizontal strokeWidth={1.75} />
                  </Button>
                }
                items={[
                  markdown && {
                    label: raw ? 'Show formatted' : 'Show as text',
                    icon: raw ? <FileText /> : <Code />,
                    onSelect: () => {
                      setRaw(!raw)
                      writeLocal(VIEW_KEY, raw ? null : 'raw')
                    },
                  },
                  // a trashed file's history is under the path it had: it's there again once it's put back
                  !!root?.history && !trashItem && { label: 'History', icon: <History />, onSelect: () => setMode('history') },
                  !!agent &&
                    !!message && {
                      label: 'Show in chat',
                      icon: <MessageCircle />,
                      onSelect: () => void navigate({ to: '/a/$slug', params: { slug: agent.slug }, search: { m: message } }),
                    },
                  { label: 'Download', icon: <Download />, onSelect: () => (location.href = api.fileRawUrl(path, true)) },
                  writable && { label: 'Rename', icon: <Pencil />, onSelect: () => setRenaming(true) },
                  writable && { label: 'Move to trash', icon: <Trash2 />, destructive: true, onSelect: () => setTrashing(true) },
                ]}
              />
            </div>
          ) : null}
        </div>
      </header>

      <div className="relative min-h-0 flex-1">
        {mode === 'edit' && content.data ? (
          <Editor
            path={path}
            opened={content.data}
            onCancel={stopEditing}
            onSaved={(saved) => {
              qc.setQueryData(keys.fileContent(path), saved)
              refreshAfterChange(qc, path, parentOf(path))
              setMode('view')
            }}
          />
        ) : !entry ? (
          <Empty title="This file isn’t there anymore" className="h-full justify-center" />
        ) : mode === 'history' ? (
          <FileHistoryView path={path} onReverted={() => (refreshAfterChange(qc, path, parentOf(path)), setMode('view'))} />
        ) : textual ? (
          content.isLoading ? (
            <div className="flex h-full items-center justify-center text-muted-foreground">
              <Spinner />
            </div>
          ) : content.error ? (
            <NoPreview path={path} why={humanError(content.error)} />
          ) : markdown && !raw ? (
            <div className="h-full overflow-y-auto px-5 py-4 scrollbar-thin sm:px-7 sm:py-6">
              <Markdown text={content.data!.content} className="mx-auto max-w-[72ch] text-[14.5px]" />
            </div>
          ) : (
            <pre className="h-full overflow-auto px-4 py-3 font-mono text-[12.5px] leading-relaxed whitespace-pre-wrap break-words scrollbar-thin sm:px-5">{content.data!.content}</pre>
          )
        ) : entry.preview === 'image' ? (
          <div className="flex h-full items-center justify-center overflow-auto bg-[repeating-conic-gradient(var(--muted)_0_25%,transparent_0_50%)] bg-[length:20px_20px] p-4">
            <img src={api.fileRawUrl(path)} alt={entry.name} className="max-h-full max-w-full rounded-lg object-contain shadow-soft" />
          </div>
        ) : entry.preview === 'pdf' ? (
          <iframe src={api.fileRawUrl(path)} title={entry.name} className="absolute inset-0 size-full border-0 bg-muted" />
        ) : (
          <NoPreview path={path} why="There’s no preview of it" />
        )}
      </div>

      {renaming ? <RenameDialog path={path} name={name} onClose={() => setRenaming(false)} onDone={(e) => onMoved(e.path)} /> : null}
      <TrashConfirm path={path} name={name} open={trashing} onOpenChange={setTrashing} onDone={onUp} />
      <Confirm
        {...UNSAVED}
        open={leaving}
        onOpenChange={setLeaving}
        onConfirm={() => {
          forgetUnsaved()
          setLeaving(false)
          setMode('view')
        }}
      />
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

function Editor({ path, opened, onCancel, onSaved }: { path: string; opened: FileContent; onCancel: () => void; onSaved: (saved: FileContent) => void }) {
  // as it was then, also when it's read again: somebody else's change in between is for the save to find
  const [from] = useState(opened)
  const [text, setText] = useState(from.content)
  const [saving, setSaving] = useState(false)
  const dirty = text !== from.content
  useUnsaved(dirty)
  const save = async () => {
    setSaving(true)
    try {
      const entry = await api.saveFile(path, text, from.entry.modifiedAt)
      forgetUnsaved()
      toast.success('Saved.')
      onSaved({ entry, content: text })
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
      <div className="flex shrink-0 items-center justify-end gap-2 border-t px-3 pt-2.5 pb-[max(0.625rem,env(safe-area-inset-bottom))] sm:px-4">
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

function RenameDialog({ path, name = nameOf(path), onClose, onDone }: { path: string; name?: string; onClose: () => void; onDone: (e: FileEntry) => void }) {
  const qc = useQueryClient()
  return (
    <NameDialog
      title="Rename"
      initial={name}
      confirmLabel="Rename"
      onClose={onClose}
      onSubmit={async (name) => {
        const entry = await api.renameFile(path, `${parentOf(path)}/${name}`)
        addToFolder(qc, entry)
        onClose()
        onDone(entry)
        forget(qc, path)
        refreshAfterChange(qc, parentOf(path))
      }}
    />
  )
}

function TrashConfirm({ path, name = nameOf(path), open, onOpenChange, onDone }: { path: string; name?: string; open: boolean; onOpenChange: (o: boolean) => void; onDone: () => void }) {
  const qc = useQueryClient()
  const [busy, setBusy] = useState(false)
  return (
    <Confirm
      open={open}
      onOpenChange={onOpenChange}
      title={`Move “${name}” to the trash?`}
      description="You can put it back from the Trash."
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
function TrashItemActions({ path, name, onPutBack, onDeleted }: { path: string; name: string; onPutBack?: (to: string) => void; onDeleted?: () => void }) {
  const qc = useQueryClient()
  const [busy, setBusy] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const putBack = async () => {
    setBusy(true)
    try {
      const e = await api.restoreFile(path)
      addToFolder(qc, e)
      toast.success(`Put back in ${parentOf(e.path).split('/').slice(1).join('/') || 'the top folder'}.`)
      forget(qc, path)
      refreshAfterChange(qc, parentOf(path), parentOf(e.path))
      onPutBack?.(e.path)
    } catch (e) {
      toast.error(humanError(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <>
      <Button variant="outline" size="sm" onClick={putBack} loading={busy}>
        Put back
      </Button>
      <Button variant="quiet" size="icon-sm" aria-label="Delete for good" onClick={() => setDeleting(true)}>
        <Trash2 />
      </Button>
      <Confirm
        open={deleting}
        onOpenChange={setDeleting}
        title={`Delete “${name}” for good?`}
        description="It can’t be brought back after this."
        confirmLabel="Delete for good"
        destructive
        onConfirm={async () => {
          try {
            await api.deleteFile(path)
            setDeleting(false)
            forget(qc, path)
            refreshAfterChange(qc, parentOf(path))
            onDeleted?.()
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
