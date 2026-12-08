import '@fontsource-variable/inter'
import '@fontsource-variable/geist-mono'
import '../styles.css'
import { MotionConfig } from 'motion/react'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { applyTheme } from '../lib/theme'
import { shell } from './shell'
import { Welcome } from './welcome'

const state = shell.state()
// Opened to change something, the answer is there at once, and the page starts with it. The first time it comes when the
// splash is over, and until then the page is the splash.
const known = await Promise.race([state, new Promise<null>((r) => setTimeout(r, 150, null))])

applyTheme()
document.documentElement.hidden = false
createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <MotionConfig reducedMotion="user">
      <Welcome known={known} state={state} />
    </MotionConfig>
  </StrictMode>,
)
