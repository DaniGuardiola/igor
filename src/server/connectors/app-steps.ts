// What igor reaches through an app on its Mac: the app has to be there, open and ready first.
import type { ConnectFlow, FlowAction } from '../flow'
import { apps, type MacApp } from '../open-browser'
import { ConnectorInputError } from './common'

/** Start the app, or bring it to the front. */
export async function openApp(app: MacApp, name: string) {
  if (!(await apps.open(app))) throw new ConnectorInputError(`igor couldn’t open ${name}. Open it on your Mac.`)
}

/** Look until it's ready; for each thing still in the way (a name) the step that gets it out of it. */
export async function getThrough<S extends string, T extends object>(
  flow: ConnectFlow,
  look: () => Promise<S | T>,
  steps: Record<S, { title: string; detail?: string; action?: FlowAction }>,
): Promise<T> {
  let now = await look()
  while (typeof now === 'string') {
    const was: S = now
    await flow.until(steps[was], async () => (now = await look()) !== was)
  }
  return now
}
