import { useEffect } from 'react'

// "(2) Juniper": how many want something (lib/attention.ts), then what the page calls itself, or else what its address says.
const parts = { calls: undefined as string | undefined, news: '', page: undefined as string | undefined, address: undefined as string | undefined }

function set(part: Partial<typeof parts>) {
  Object.assign(parts, part)
  document.title = parts.calls ?? parts.news + (parts.page ?? parts.address ?? 'igor')
}

/** What the browser’s tab and its history call this page. Most are named by their address (shell/page-title.tsx). */
export function useTitle(text: string | undefined) {
  useEffect(() => {
    set({ page: text })
    return () => set({ page: undefined })
  }, [text])
}

/** somebody calls: before all else */
export function useCallTitle(text: string) {
  useEffect(() => {
    set({ calls: text })
    return () => set({ calls: undefined })
  }, [text])
}

export const useAddressTitle = (address: string | undefined) => useEffect(() => set({ address }), [address])
export const useTitleNews = (count: number) => useEffect(() => set({ news: count ? `(${count}) ` : '' }), [count])
