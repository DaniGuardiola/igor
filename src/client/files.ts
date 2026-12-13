// How a file can be looked at in igor.

export interface FileToSee {
  url: string
  name: string
  mime: string
}

export type Look = 'picture' | 'pdf' | 'video' | 'sound' | 'page' | 'markdown' | 'table' | 'text'

const BY_NAME: [RegExp, Look][] = [
  [/\.(md|markdown)$/i, 'markdown'],
  [/\.(csv|tsv)$/i, 'table'],
  [/\.(txt|log|json|ya?ml|toml|ini|xml|ics|vcf|srt|sql|sh|py|js|ts|css)$/i, 'text'],
]

/** null: it can only be saved */
export function lookOf({ name, mime }: Pick<FileToSee, 'name' | 'mime'>): Look | null {
  if (/^image\/(png|jpe?g|gif|webp|avif|svg\+xml)/.test(mime)) return 'picture'
  if (mime === 'application/pdf') return 'pdf'
  if (mime.startsWith('video/')) return 'video'
  if (mime.startsWith('audio/')) return 'sound'
  if (mime === 'text/html') return 'page'
  if (mime === 'text/csv') return 'table'
  if (mime === 'text/markdown') return 'markdown'
  return BY_NAME.find(([ext]) => ext.test(name))?.[1] ?? (mime.startsWith('text/') || mime === 'application/json' ? 'text' : null)
}

/** The rows of a CSV, up to `max`. The separator is the one its first line has most of. */
export function rowsOf(csv: string, max: number): string[][] {
  const line = csv.slice(0, csv.indexOf('\n') + 1 || undefined)
  const count = (sep: string) => line.split(sep).length
  const sep = [',', ';', '\t'].reduce((a, b) => (count(b) > count(a) ? b : a))
  const rows: string[][] = []
  let row: string[] = []
  let cell = ''
  let quoted = false
  const endRow = () => {
    row.push(cell)
    if (row.some((c) => c !== '')) rows.push(row)
    row = []
    cell = ''
  }
  for (let i = 0; i < csv.length && rows.length < max; i++) {
    const c = csv[i]
    if (quoted) {
      if (c !== '"') cell += c
      else if (csv[i + 1] === '"') cell += csv[++i]
      else quoted = false
    } else if (c === '"' && !cell) quoted = true
    else if (c === sep) {
      row.push(cell)
      cell = ''
    } else if (c === '\n') endRow()
    else if (c !== '\r') cell += c
  }
  if (rows.length < max && (cell || row.length)) endRow()
  return rows
}

/** the next picture, or the one before; null: there is none */
export function pictureFrom(files: FileToSee[], url: string, step: 1 | -1): FileToSee | null {
  const pictures = files.filter((f) => lookOf(f) === 'picture')
  const at = pictures.findIndex((f) => f.url === url)
  return at < 0 ? null : (pictures[at + step] ?? null)
}
