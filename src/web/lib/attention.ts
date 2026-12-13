// Somebody needs you or wrote, and igor isn't in front: its tab says so, and its icon where it's installed.
import { useRouterState } from '@tanstack/react-router'
import { useEffect, useSyncExternalStore } from 'react'
import { useAssistants, wantsYou } from '@client/attention'
import { host } from '@client/host'
import { isDesktopApp } from './desktop'
import { useTitleNews } from './title'

const slugIn = (pathname: string) => /^\/a\/([^/]+)/.exec(pathname)?.[1] ?? null

/** whose page this is: their chat, settings or a task of theirs */
export const useAgentSlug = () => useRouterState({ select: (s) => slugIn(s.location.pathname) })

/** whose chat this is */
export const useChatSlug = () => useRouterState({ select: (s) => (/^\/a\/[^/]+\/?$/.test(s.location.pathname) ? slugIn(s.location.pathname) : null) })

/** whose chat is being looked at right now */
export function useChatInView(): string | null {
  const slug = useChatSlug()
  const inFront = useSyncExternalStore(host.onAwake, host.awake)
  return inFront ? slug : null
}

/** For the whole app, once. The Mac app does its own. */
export function useAttention() {
  const open = useChatInView()
  const all = useAssistants(open)
  const count = isDesktopApp() ? 0 : all.filter(wantsYou).length
  useTitleNews(count)
  useEffect(() => {
    const icon = document.querySelector<HTMLLinkElement>('link[rel=icon]')
    if (icon) icon.href = count ? '/favicon-news.svg' : '/favicon.svg'
    if (matchMedia('(display-mode: standalone)').matches) void navigator.setAppBadge?.(count).catch(() => {})
  }, [count])
}
