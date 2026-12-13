// The plugins that run inside igor, because they need the whole Mac, in the order shown in the UI.
import { bank } from '../connectors/bank'
import { beeper } from '../connectors/beeper'
import { calendar } from '../connectors/calendar'
import type { ConnectorDef } from '../connectors/common'
import { drive } from '../connectors/drive'
import { findhub } from '../connectors/findhub'
import { mail } from '../connectors/mail'
import { pass } from '../connectors/pass'

export const BUILTINS: ConnectorDef[] = [mail, calendar, beeper, drive, pass, bank, findhub]

export const builtinById = new Map(BUILTINS.map((d) => [d.id, d]))
