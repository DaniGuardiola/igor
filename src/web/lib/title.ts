import { useEffect } from 'react'

/** What the browser’s tab and its history call this page. */
export function useTitle(text: string | undefined) {
  useEffect(() => {
    document.title = text ? `${text} · igor` : 'igor'
    return () => void (document.title = 'igor')
  }, [text])
}
