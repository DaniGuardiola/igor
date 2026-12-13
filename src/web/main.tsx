import '@fontsource-variable/inter'
import '@fontsource-variable/geist-mono'
import './styles.css'
import './lib/host'
import { QueryClientProvider } from '@tanstack/react-query'
import { RouterProvider } from '@tanstack/react-router'
import { MotionConfig } from 'motion/react'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { Toaster } from 'sonner'
import { TooltipProvider } from './components/ui/tooltip'
import { useAppEvents } from '@client/app-events'
import { useDesktopCommand } from './lib/desktop'
import { queryClient } from '@client/queries'
import { useIsDark, useSystemThemeSync } from './lib/theme'
import { router } from './router'

function App() {
  useAppEvents(queryClient)
  useSystemThemeSync()
  useDesktopCommand((command) => {
    if (!command.startsWith('/')) return false
    router.history.push(command)
    return true
  })
  const dark = useIsDark()
  return (
    <QueryClientProvider client={queryClient}>
      <MotionConfig reducedMotion="user" transition={{ type: 'spring', duration: 0.35, bounce: 0.1 }}>
        <TooltipProvider delay={500}>
          <RouterProvider router={router} />
        </TooltipProvider>
      </MotionConfig>
      <Toaster
        position="top-center"
        theme={dark ? 'dark' : 'light'}
        closeButton
        toastOptions={{
          classNames: {
            toast: '!rounded-2xl !border-border !bg-popover !text-popover-foreground !shadow-pop !font-sans',
            description: '!text-muted-foreground',
          },
        }}
      />
    </QueryClientProvider>
  )
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
