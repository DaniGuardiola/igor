import { createContext, memo, useContext } from 'react'
import { EnrichedMarkdownText } from 'react-native-enriched-markdown'
import remend from 'remend'
import { useCSSVariable, useUniwind } from 'uniwind'
import { withoutHalfTable, withoutPictures } from '@client/markdown'
import { follow } from './actions'
import { InBubble, LINE } from './base'
import { source } from './source'

const picture = ({ url }: { url: string }) => source(url)

const COLORS = ['--color-foreground', '--color-muted', '--color-muted-foreground', '--color-brand', '--color-brand-text', '--color-border', '--color-border-strong', '--color-background']

// github-light and github-dark, as in the browser
const CODE = {
  light: {
    keyword: '#d73a49',
    string: '#032f62',
    function: '#6f42c1',
    type: '#6f42c1',
    attribute: '#6f42c1',
    number: '#005cc5',
    constant: '#005cc5',
    property: '#005cc5',
    tag: '#22863a',
    comment: '#6a737d',
  },
  dark: {
    keyword: '#f97583',
    string: '#9ecbff',
    function: '#b392f0',
    type: '#b392f0',
    attribute: '#b392f0',
    number: '#79b8ff',
    constant: '#79b8ff',
    property: '#79b8ff',
    tag: '#85e89d',
    comment: '#6a737d',
  },
}

/** Whether a finger held on a text selects it. Not in a chat, where it is for the whole message. */
export const Selectable = createContext(true)

/** What an assistant writes. While it is still writing, what is half written is drawn as if it were finished. */
export const Markdown = memo(function Markdown({ text, streaming = false }: { text: string; streaming?: boolean }) {
  const [fg, muted, quiet, brand, link, line, strong, page] = useCSSVariable(COLORS) as string[]
  const [apart, border] = useContext(InBubble) ? [page, strong] : [muted, line]
  const selectable = useContext(Selectable)
  const words = withoutPictures(text)
  const code = { operator: fg, punctuation: fg, variable: fg, embedded: fg, ...(useUniwind().theme === 'dark' ? CODE.dark : CODE.light) }
  // the numbers of .prose-igor
  const body = { color: fg, fontFamily: 'Inter', fontSize: 16, lineHeight: LINE, marginTop: 0, marginBottom: 12 }
  const heading = (fontSize: number) => ({ ...body, fontSize, lineHeight: fontSize * 1.3, fontWeight: '600', marginTop: 8 })
  const mono = { fontFamily: 'Geist Mono', color: fg, backgroundColor: apart }
  return (
    <EnrichedMarkdownText
      flavor="github"
      selectable={selectable}
      markdown={streaming ? remend(withoutHalfTable(words)) : words}
      streamingAnimation={streaming}
      enableTaskListItemToggle={false}
      enableBlockContextMenu={false}
      resolveImageSource={picture}
      onLinkPress={({ url }) => follow(url)}
      markdownStyle={{
        paragraph: body,
        h1: heading(21),
        h2: heading(18),
        h3: heading(16),
        list: { ...body, bulletColor: quiet, markerColor: quiet, markerMinWidth: 20, marginLeft: 20, itemSpacing: 4 },
        link: { color: link, underline: true },
        strong: { color: fg },
        code: { ...mono, fontSize: 14, borderColor: apart },
        codeBlock: { ...mono, fontSize: 13, lineHeight: 20, borderColor: border, borderRadius: 12, padding: 12, syntaxColors: code },
        table: {
          ...body,
          fontSize: 14,
          lineHeight: 20,
          headerBackgroundColor: apart,
          headerTextColor: fg,
          rowEvenBackgroundColor: 'transparent',
          rowOddBackgroundColor: 'transparent',
          borderColor: border,
          borderRadius: 12,
        },
        blockquote: { ...body, color: quiet, borderColor: strong, borderWidth: 2, gapWidth: 12, backgroundColor: 'transparent' },
        image: { maxHeight: 288, resizeMode: 'contain', borderRadius: 12, marginTop: 0, marginBottom: 12 },
        taskList: { checkedColor: brand, checkmarkColor: '#fff', borderColor: strong, checkedTextColor: fg },
        thematicBreak: { color: border, height: 1, marginTop: 10, marginBottom: 22 },
      }}
    />
  )
})
