import { Check, Copy } from 'lucide-react'
import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import { Button } from './button'

/** `what` it copies, for screen readers: "code", "address" */
export function CopyButton({ text, what }: { text: string | (() => string); what: string }) {
  const [copied, setCopied] = useState(false)
  useEffect(() => {
    if (!copied) return
    const t = setTimeout(() => setCopied(false), 1_500)
    return () => clearTimeout(t)
  }, [copied])
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(typeof text === 'string' ? text : text())
      setCopied(true)
    } catch {
      toast.error(`Couldn’t copy. Press and hold the ${what} to select it.`)
    }
  }
  return (
    <Button type="button" variant="quiet" size="icon-sm" aria-label={copied ? 'Copied' : `Copy ${what}`} onClick={() => void copy()}>
      {copied ? <Check /> : <Copy />}
    </Button>
  )
}
