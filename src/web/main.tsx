import '@fontsource-variable/inter'
import '@fontsource-variable/geist-mono'
import './styles.css'
import './lib/host'
import { QueryClientProvider } from '@tanstack/react-query'
import { RouterProvider } from '@tanstack/react-router'
import { MotionConfig } from 'motion/react'
import { StrictMode, useEffect } from 'react'
import { createRoot } from 'react-dom/client'
import { Toaster } from 'sonner'
import { TooltipProvider } from './components/ui/tooltip'
import { useAppEvents } from '@client/app-events'
import { useConnection } from '@client/connection'
import { openSharedAppEvents } from './lib/app-events'
import { useDesktopCommand } from './lib/desktop'
import { keepCurrent } from './lib/stale'
import { queryClient } from '@client/queries'
import { useIsDark, useSystemThemeSync } from './lib/theme'
import { loadAllPages, router } from './router'

/** over the composer, where there is one (components/chat/thread-view.tsx) */
const TOASTS = { bottom: 'calc(var(--composer-h, env(safe-area-inset-bottom)) + 0.75rem)' }

function App() {
  useAppEvents(queryClient, openSharedAppEvents)
  useSystemThemeSync()
  useDesktopCommand((command) => {
    if (!command.startsWith('/')) return false
    router.history.push(command)
    return true
  })
  const dark = useIsDark()
  const isAway = useConnection() !== 'here'
  useEffect(() => void document.documentElement.toggleAttribute('data-away', isAway), [isAway])
  return (
    <QueryClientProvider client={queryClient}>
      <MotionConfig reducedMotion="user" transition={{ type: 'spring', duration: 0.35, bounce: 0.1 }}>
        <TooltipProvider delay={500}>
          <RouterProvider router={router} />
        </TooltipProvider>
      </MotionConfig>
      <Toaster
        position="bottom-center"
        offset={TOASTS}
        mobileOffset={TOASTS}
        theme={dark ? 'dark' : 'light'}
        toastOptions={{
          classNames: {
            toast: '!rounded-2xl !border-border !bg-popover !text-popover-foreground !shadow-pop !font-sans',
            description: '!text-muted-foreground',
            actionButton: '!h-8 !rounded-full !border !border-solid !border-border !bg-card !px-3.5 !text-[13px] !font-medium !text-foreground',
          },
        }}
      />
    </QueryClientProvider>
  )
}

// the first page comes first
window.addEventListener('load', () => (window.requestIdleCallback ?? setTimeout)(() => void loadAllPages()))

keepCurrent((look) => router.subscribe('onResolved', look))

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
