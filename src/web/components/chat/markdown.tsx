import { code } from '@streamdown/code'
import { memo, useRef, useState, type ComponentProps } from 'react'
import { extractTableDataFromElement, Streamdown, tableDataToMarkdown, type Components } from 'streamdown'
import { cn } from '@client/format'
import { withoutHalfTable } from '@client/markdown'
import { CopyButton } from '../ui/copy-button'

function Link({ href, children }: ComponentProps<'a'>) {
  const external = !!href && /^https?:\/\//.test(href) && !href.startsWith(window.location.origin)
  return (
    <a href={href} target={external ? '_blank' : undefined} rel={external ? 'noopener noreferrer' : undefined}>
      {children}
    </a>
  )
}

const OURS = /^\/(api\/files|avatars|api\/connectors)\//

/** A picture of igor's own. One from anywhere else is only a link: nothing is asked for there until it's pressed. */
function Picture({ src, alt }: ComponentProps<'img'>) {
  if (typeof src !== 'string' || !src) return <>{alt}</>
  if (OURS.test(src)) return <img src={src} alt={alt ?? ''} className="max-h-72 rounded-xl" />
  const host = URL.canParse(src) ? new URL(src).host : ''
  return <Link href={src}>{[alt, host].filter(Boolean).join(' · ')}</Link>
}

/** As wide as it wants to be, and it scrolls sideways. */
function Table({ children }: ComponentProps<'table'>) {
  const table = useRef<HTMLTableElement>(null)
  return (
    <div className="table-box">
      <div className="table-scroll scrollbar-thin">
        <table ref={table}>{children}</table>
      </div>
      <CopyButton what="table" text={() => tableDataToMarkdown(extractTableDataFromElement(table.current!))} />
    </div>
  )
}

// plain elements: how they look is in prose.css
const PLAIN = ['h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'blockquote', 'hr', 'ul', 'ol', 'li', 'strong', 'thead', 'tbody', 'tr', 'th', 'td'] as const

// Outside the component so Streamdown's per-block memo holds while tokens stream in.
const components = { ...Object.fromEntries(PLAIN.map((tag) => [tag, tag])), a: Link, img: Picture, table: Table } as Components
const plugins = { code }
const shikiTheme: ['github-light', 'github-dark'] = ['github-light', 'github-dark']
const linkSafety = { enabled: false }
const controls = { code: { download: false } }

export const Markdown = memo(function Markdown({ text, streaming = false, className }: { text: string; streaming?: boolean; className?: string }) {
  // the other way would draw all of it again when it ends
  const [mode] = useState<'streaming' | 'static'>(streaming ? 'streaming' : 'static')
  return (
    <Streamdown
      mode={mode}
      isAnimating={streaming}
      animated={streaming}
      plugins={plugins}
      shikiTheme={shikiTheme}
      linkSafety={linkSafety}
      controls={controls}
      components={components}
      lineNumbers={false}
      codeBlockMaxHeight={420}
      className={cn('prose-igor', className)}
    >
      {streaming ? withoutHalfTable(text) : text}
    </Streamdown>
  )
})
