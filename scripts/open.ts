// pnpm open: opens igor in your browser, signed in on this Mac (igor only answers browsers with its key).
import { localUrl, openBrowser, waitAnswering } from '../src/server/open'

if (!(await waitAnswering(process.env.IGOR_OPEN_WAIT_MS ? Number(process.env.IGOR_OPEN_WAIT_MS) : 5_000))) {
  console.error(`igor isn't running (nothing answers on ${localUrl()}).\nStart it with "pnpm start", or "pnpm service install" to keep it running in the background.`)
  process.exit(1)
}
if (!(await openBrowser())) {
  console.error("Couldn't open your browser.")
  process.exit(1)
}
console.log(`Opened igor in your browser (${localUrl()}).`)
