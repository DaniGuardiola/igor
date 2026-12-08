// /welcome: the first thing to see of an igor without assistants. In the Mac app, whoever set it up there has seen its own
// welcome (../welcome) and starts at /new.
import { Navigate, useNavigate } from '@tanstack/react-router'
import { ArrowRight } from 'lucide-react'
import { useEffect, useState } from 'react'
import { useComputerSetup } from '@web/components/computer/computer-setup'
import { Button, buttonVariants } from '@web/components/ui/button'
import { CHOOSE_IGOR, isDesktopApp } from '@web/lib/desktop'
import { useAgents } from '@web/lib/queries'
import { Frame, Hello, Part, Screen, useKey } from '@web/welcome/frame'
import { splashSince } from './index-redirect'

/** when the mark has drawn itself */
const DRAWN = 1300

export function WelcomePage() {
  const navigate = useNavigate()
  const agents = useAgents()
  const computer = useComputerSetup()
  const [drawn] = useState(splashSince)
  const [splash, setSplash] = useState(true)
  useEffect(() => {
    // the app's cover has drawn it already
    const t = setTimeout(setSplash, isDesktopApp() ? 200 : Math.max(0, DRAWN - drawn), false)
    return () => clearTimeout(t)
  }, [drawn])
  const start = () => void navigate({ to: '/new' })
  useKey('Enter', (e) => {
    if (!splash && e.target === document.body) start()
  })

  if (agents.data?.length) return <Navigate to="/" replace />
  return (
    <Frame splash={splash} drawing={splash} drawn={drawn}>
      <Screen key="welcome" slow>
        <Hello />
        <Part className="mt-[clamp(1.5rem,5dvh,2.5rem)]">
          <Button size="lg" className="h-auto min-h-12 max-w-full px-7 py-2 text-[16px] whitespace-normal" onClick={start}>
            Set up your first assistant
          </Button>
          {computer?.setup || computer?.state === 'starting' ? (
            <p className="mx-auto mt-4 max-w-[20rem] text-[13.5px] leading-relaxed text-balance text-muted-foreground">The computer your assistants work on is getting ready meanwhile.</p>
          ) : null}
        </Part>
        {isDesktopApp() ? (
          <Part className="mt-[clamp(1rem,4dvh,2rem)]">
            <a href={CHOOSE_IGOR} className={buttonVariants({ variant: 'ghost', className: 'h-auto min-h-9 max-w-full py-1.5 whitespace-normal' })}>
              Use an igor that runs somewhere else <ArrowRight className="text-muted-foreground" />
            </a>
          </Part>
        ) : null}
      </Screen>
    </Frame>
  )
}
