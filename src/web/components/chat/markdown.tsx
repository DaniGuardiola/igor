import { code } from '@streamdown/code'
import { memo, type ComponentProps } from 'react'
import { Streamdown } from 'streamdown'
import { cn } from '@web/lib/utils'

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
const components = { a: Link }

export const Markdown = memo(function Markdown({
  text,
  streaming = false,
  className,
}: {
  text: string
  streaming?: boolean
  className?: string
}) {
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
