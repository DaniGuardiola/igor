import { code } from '@streamdown/code'
import { memo, type ComponentProps } from 'react'
import { Streamdown } from 'streamdown'
import { cn } from '@client/format'

// Module-level constants so Streamdown's per-block memo holds while tokens stream in.
const plugins = { code }
const shikiTheme: ['github-light', 'github-dark'] = ['github-light', 'github-dark']
const linkSafety = { enabled: false }
const controls = { code: true, table: true }

function Link({ href, children, ...rest }: ComponentProps<'a'>) {
  const external = !!href && /^https?:\/\//.test(href) && !href.startsWith(window.location.origin)
  return (
    <a href={href} {...rest} target={external ? '_blank' : undefined} rel={external ? 'noopener noreferrer' : undefined}>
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
const components = { a: Link, img: Picture }

export const Markdown = memo(function Markdown({ text, streaming = false, className }: { text: string; streaming?: boolean; className?: string }) {
  return (
    <Streamdown
      mode={streaming ? 'streaming' : 'static'}
      isAnimating={streaming}
      animated={streaming}
      caret={streaming ? 'block' : undefined}
      plugins={plugins}
      shikiTheme={shikiTheme}
      linkSafety={linkSafety}
      controls={controls}
      components={components}
      codeBlockMaxHeight={420}
      className={cn('prose-igor', className)}
    >
      {text}
    </Streamdown>
  )
})
