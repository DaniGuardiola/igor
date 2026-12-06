// The connectors igor knows, in the order shown in the UI. Each definition lives in its own file
// (id, name, icon, capabilities, launch spec or native tools, health check, per-tool effects).
import { bank } from './bank'
import { beeper } from './beeper'
import { calendar } from './calendar'
import type { ConnectorDef } from './common'
import { drive } from './drive'
import { findhub } from './findhub'
import { mail } from './mail'
import { pass } from './pass'

export const CATALOG: ConnectorDef[] = [mail, calendar, beeper, drive, pass, bank, findhub]

export const catalogById = new Map(CATALOG.map((d) => [d.id, d]))

export type { ConnectorDef } from './common'
