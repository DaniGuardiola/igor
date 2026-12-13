// A file of the chat, over all of it: pictures one after the other, documents to read, video and sound.
import { Dialog as BaseDialog } from '@base-ui/react/dialog'
import { useQuery } from '@tanstack/react-query'
import { ChevronLeft, ChevronRight, Download, X } from 'lucide-react'
import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { humanError, request } from '@client/api'
import { lookOf, pictureFrom, rowsOf, type FileToSee } from '@client/files'
import { cn } from '@client/format'
import { useBack } from '../ui/dialog'
import { LoadError } from '../ui/misc'
import { Spinner } from '../ui/spinner'
import { Markdown } from './markdown'

const Show = createContext<(url: string) => boolean>(() => false)

/** Shows the file at an address; false: it can't be shown here, only saved. */
export const useViewer = () => useContext(Show)

/** A page in a frame has all of a PDF only where the browser's viewer can be in one; an iPhone says so, and shows the first page. */
const framesPdf = () => navigator.pdfViewerEnabled && !(/iP(hone|ad)/.test(navigator.userAgent) || (navigator.maxTouchPoints > 1 && /Mac/.test(navigator.userAgent)))

/** `files`: what can be looked at from in here */
export function Viewer({ files, children }: { files: FileToSee[]; children: ReactNode }) {
  const [open, setOpen] = useState(false)
  const [file, setFile] = useState<FileToSee | null>(null)
  const latest = useRef(files)
  useEffect(() => void (latest.current = files), [files])
  const show = useMemo(
    () => (url: string) => {
      const found = latest.current.find((f) => f.url === url)
      const look = found && lookOf(found)
      if (!look) return false
      if (look === 'pdf' && !framesPdf()) return !!window.open(url, '_blank')
      setFile(found)
      setOpen(true)
      return true
    },
    [],
  )
  const close = () => setOpen(false)
  useBack(open, close)
  const before = file && pictureFrom(files, file.url, -1)
  const after = file && pictureFrom(files, file.url, 1)
  const swipe = useRef<{ x: number; y: number } | null>(null)

  return (
    <Show value={show}>
      {children}
      <BaseDialog.Root open={open} onOpenChange={setOpen}>
        <BaseDialog.Portal>
          <BaseDialog.Backdrop className="fixed inset-0 z-50 bg-black/94 transition-opacity duration-150 data-ending-style:opacity-0 data-starting-style:opacity-0" />
          <BaseDialog.Popup
            onKeyDown={(e) => {
              const to = e.key === 'ArrowLeft' ? before : e.key === 'ArrowRight' ? after : null
              if (to) setFile(to)
            }}
            onPointerDown={(e) => (swipe.current = e.pointerType === 'touch' ? { x: e.clientX, y: e.clientY } : null)}
            onPointerUp={(e) => {
              const from = swipe.current
              swipe.current = null
              if (!from || Math.abs(e.clientX - from.x) < 60 || Math.abs(e.clientY - from.y) > 60) return
              const to = e.clientX > from.x ? before : after
              if (to) setFile(to)
            }}
            className="fixed inset-0 z-50 flex flex-col text-white transition-[opacity,scale] duration-150 outline-none data-ending-style:scale-[0.98] data-ending-style:opacity-0 data-starting-style:scale-[0.98] data-starting-style:opacity-0"
          >
            {file ? (
              <>
                <div className="top-bar flex h-14 shrink-0 items-center gap-1 pr-2 pl-4 pt-safe box-content">
                  <BaseDialog.Title className="min-w-0 flex-1 truncate text-[14px] font-medium">{file.name}</BaseDialog.Title>
                  <a href={file.url} download={file.name} aria-label={`Save ${file.name}`} className={BUTTON}>
                    <Download className="size-[18px]" strokeWidth={1.75} />
                  </a>
                  <BaseDialog.Close aria-label="Close" className={BUTTON}>
                    <X className="size-5" strokeWidth={1.75} />
                  </BaseDialog.Close>
                </div>
                <Content key={file.url} file={file} onClose={close} />
                {before ? <Arrow label="Previous picture" side="left-3" icon={<ChevronLeft />} onClick={() => setFile(before)} /> : null}
                {after ? <Arrow label="Next picture" side="right-3" icon={<ChevronRight />} onClick={() => setFile(after)} /> : null}
              </>
            ) : null}
          </BaseDialog.Popup>
        </BaseDialog.Portal>
      </BaseDialog.Root>
    </Show>
  )
}

const BUTTON =
  'flex size-11 shrink-0 items-center justify-center rounded-full text-white/80 outline-none transition-colors hover:bg-white/15 hover:text-white focus-visible:ring-[3px] focus-visible:ring-white/60'

/** a finger swipes */
const Arrow = ({ label, side, icon, onClick }: { label: string; side: string; icon: ReactNode; onClick: () => void }) => (
  <button type="button" aria-label={label} onClick={onClick} className={cn(BUTTON, 'absolute top-1/2 -translate-y-1/2 bg-black/40 pointer-coarse:hidden', side)}>
    {icon}
  </button>
)

const MAX_TEXT = 500_000
const MAX_ROWS = 500

async function isThere(url: string) {
  const { ok, status } = await fetch(url, { method: 'HEAD' })
  if (!ok) throw new Error(status === 404 ? 'This file is gone.' : 'Couldn’t open this file.')
  return null
}

function Content({ file, onClose }: { file: FileToSee; onClose: () => void }) {
  const look = lookOf(file)
  const isText = look === 'markdown' || look === 'table' || look === 'text'
  const it = useQuery({
    queryKey: ['file', file.url],
    // the others load by themselves, but say nothing a person can read when they're gone
    queryFn: () => (isText ? request<string>(file.url) : isThere(file.url)),
    enabled: look !== 'picture',
    staleTime: Infinity,
    retry: false,
  })
  const beside = (e: React.MouseEvent) => e.target === e.currentTarget && onClose()
  if (look === 'picture') return <WholePicture file={file} onClose={onClose} />
  const paper = 'mx-auto w-full max-w-[860px] rounded-t-2xl bg-background text-foreground sm:rounded-2xl'
  return (
    <div onClick={beside} className="flex min-h-0 flex-1 flex-col sm:px-6 sm:pb-6">
      {it.isPending ? (
        <Spinner className="m-auto size-6 text-white/70" />
      ) : it.isError ? (
        <div className={cn(paper, 'my-auto max-w-sm rounded-2xl')}>
          <LoadError text={humanError(it.error)} onRetry={() => void it.refetch()} loading={it.isFetching} />
        </div>
      ) : look === 'video' ? (
        <video src={file.url} controls autoPlay playsInline className="m-auto max-h-full max-w-full rounded-lg" />
      ) : look === 'sound' ? (
        <audio src={file.url} controls autoPlay className="m-auto w-[min(420px,calc(100vw-2rem))]" />
      ) : look === 'pdf' || look === 'page' ? (
        <iframe src={file.url} title={file.name} sandbox={look === 'page' ? '' : undefined} className={cn(paper, 'min-h-0 flex-1 overflow-hidden', look === 'page' ? 'bg-white' : 'max-w-[1000px]')} />
      ) : (
        <div className={cn(paper, 'min-h-0 grow overflow-auto p-5 scrollbar-thin sm:grow-0 sm:p-8', look === 'table' && 'sm:w-fit sm:max-w-full')}>
          <Text look={look} text={it.data!.slice(0, MAX_TEXT)} />
        </div>
      )}
    </div>
  )
}

function Text({ look, text }: { look: ReturnType<typeof lookOf>; text: string }) {
  if (look === 'markdown') return <Markdown text={text} />
  if (look === 'text') return <pre className="font-mono text-[13px] leading-relaxed wrap-anywhere whitespace-pre-wrap">{text}</pre>
  const [head = [], ...rows] = rowsOf(text, MAX_ROWS + 1)
  return (
    <div className="prose-igor">
      <table>
        <thead>
          <tr>
            {head.map((cell, i) => (
              <th key={i}>{cell}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, i) => (
            <tr key={i}>
              {row.map((cell, j) => (
                <td key={j}>{cell}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

/** All of it on the screen; pressed, in its real size around there. */
function WholePicture({ file, onClose }: { file: FileToSee; onClose: () => void }) {
  const [real, setReal] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  const press = (e: React.MouseEvent<HTMLImageElement>) => {
    const img = e.currentTarget
    const shown = img.getBoundingClientRect()
    if (!real && img.naturalWidth <= shown.width * 1.05) return
    const [x, y] = [(e.clientX - shown.left) / shown.width, (e.clientY - shown.top) / shown.height]
    setReal(!real)
    requestAnimationFrame(() => box.current?.scrollTo(x * img.naturalWidth - box.current.clientWidth / 2, y * img.naturalHeight - box.current.clientHeight / 2))
  }
  return (
    <div
      ref={box}
      onClick={(e) => e.target === e.currentTarget && onClose()}
      // what is dragged there isn't a swipe to the next one
      onPointerDown={(e) => real && e.stopPropagation()}
      className={cn('flex min-h-0 flex-1 p-2 sm:px-16 sm:pb-6', real ? 'overflow-auto overscroll-contain' : 'touch-pinch-zoom')}
    >
      <img src={file.url} alt={file.name} onClick={press} className={cn('m-auto rounded-lg', real ? 'max-w-none cursor-zoom-out' : 'max-h-full max-w-full cursor-zoom-in object-contain')} />
    </div>
  )
}
