// The plugins that run inside igor, because they need the whole Mac, in the order shown in the UI.
import { beeper } from '../../../plugins/beeper'
import { calendar } from '../../../plugins/calendar'
import { drive } from '../../../plugins/drive'
import { email } from '../../../plugins/email'
import { findhub } from '../../../plugins/findhub'
import { mail } from '../../../plugins/mail'
import { pass } from '../../../plugins/pass'
import { bank } from '../connectors/bank'
import type { ConnectorDef } from '../connectors/common'

export const BUILTINS: ConnectorDef[] = [email, mail, calendar, beeper, drive, pass, bank, findhub]

export const builtinById = new Map(BUILTINS.map((d) => [d.id, d]))
