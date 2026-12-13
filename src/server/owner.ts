// The owner's profile: who igor works for. igor knows nothing about the owner until onboarding asks:
// the name and timezone live in settings.json (`owner`), "about" is shared/USER.md (the profile the
// agents read and may extend through their memory tools).
import fs from 'node:fs'
import path from 'node:path'
import type { OwnerProfile } from '@shared/types'
import type { OwnerProfileInput } from '@shared/api'
import { asMatrixId, MATRIX_ID } from '@shared/matrix-id'
import { paths, settings, updateSettings, writeAtomic, type Settings } from './config'
import { getDb } from './db'
import { sharedPath } from './shared-folders'

export const OWNER_NAME_MAX = 60
/** matches what the prompt reads of shared/USER.md (agents' USER_PROFILE_CAP) */
export const OWNER_ABOUT_MAX = 16_000

export class OwnerProfileError extends Error {}

const userFile = () => path.join(paths.shared, 'USER.md')

export function isValidTimezone(tz: string): boolean {
  if (!tz || typeof tz !== 'string') return false
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz })
    return true
  } catch {
    return false
  }
}

/** The server's own zone (what "now" means before the owner picked one). */
export function serverTimezone(): string {
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone
    if (tz && isValidTimezone(tz)) return tz
  } catch {
    /* fall through */
  }
  return 'UTC'
}

/** The owner's IANA zone: the saved one, else the server's. */
export function ownerTimezone(): string {
  const tz = (settings().owner?.timezone ?? '').trim()
  return isValidTimezone(tz) ? tz : serverTimezone()
}

/** The owner's name, or `fallback` until onboarding saved one ("the user" for model-facing text). */
export function ownerName(fallback = 'the user'): string {
  const name = (settings().owner?.name ?? '').trim()
  return name || fallback
}

/** shared/USER.md, which the assistants write in, too */
export function ownerAbout(): string {
  try {
    return fs.readFileSync(sharedPath(userFile()) ?? '', 'utf8').trim()
  } catch {
    return ''
  }
}

/** "@you:beeper.com" */
export { MATRIX_ID }

/**
 * The owner's Matrix ID: the one saved in their profile, or (never saved) the one Matrix accounts set
 * up before it was part of the profile already talk to.
 */
export function ownerMatrixId(): string | null {
  const saved = settings().owner?.matrixUserId
  if (saved !== undefined) return saved.trim() || null
  try {
    const rows = getDb().prepare("SELECT config FROM channel WHERE kind = 'matrix' ORDER BY id").all() as { config: string }[]
    for (const r of rows) {
      const id = (JSON.parse(r.config) as { ownerUserId?: string }).ownerUserId
      if (id && MATRIX_ID.test(id)) return id
    }
  } catch {}
  return null
}

/** The owner's profile, or null until a name was saved. */
export function ownerProfile(): OwnerProfile | null {
  const name = (settings().owner?.name ?? '').trim()
  if (!name) return null
  return { name, timezone: ownerTimezone(), about: ownerAbout(), matrixUserId: ownerMatrixId(), showsWork: !!settings().owner?.showsWork }
}

/** Validate and save the profile. Throws OwnerProfileError with a human message on bad input. */
export function saveOwnerProfile(input: OwnerProfileInput): OwnerProfile {
  const name = typeof input?.name === 'string' ? input.name.trim() : ''
  if (!name) throw new OwnerProfileError('Please enter your name.')
  patchOwnerProfile(input)
  return ownerProfile()!
}

/**
 * Save the fields given (absent = keep). Used by the profile form (name required there) and by the
 * assistants' set_owner_profile tool, which may save a timezone before it knows a name.
 */
export function patchOwnerProfile(input: Partial<OwnerProfileInput>): void {
  let name: string | undefined
  if (input.name !== undefined && input.name !== null) {
    if (typeof input.name !== 'string' || !input.name.trim()) throw new OwnerProfileError('Please enter your name.')
    name = input.name.trim()
    if (name.length > OWNER_NAME_MAX) throw new OwnerProfileError(`The name can be up to ${OWNER_NAME_MAX} characters.`)
  }
  let timezone: string | undefined
  if (input.timezone !== undefined && input.timezone !== null) {
    if (typeof input.timezone !== 'string') throw new OwnerProfileError('The timezone must be a text like "Europe/London".')
    timezone = input.timezone.trim()
    if (timezone && !isValidTimezone(timezone)) throw new OwnerProfileError(`"${timezone}" is not a known timezone.`)
  }
  let about: string | undefined
  if (input.about !== undefined && input.about !== null) {
    if (typeof input.about !== 'string') throw new OwnerProfileError('"About you" must be text.')
    about = input.about.trim()
    if (about.length > OWNER_ABOUT_MAX) throw new OwnerProfileError(`"About you" can be up to ${OWNER_ABOUT_MAX} characters.`)
  }

  let matrixUserId: string | undefined
  if (input.matrixUserId !== undefined) {
    if (input.matrixUserId !== null && typeof input.matrixUserId !== 'string') throw new OwnerProfileError('The Matrix ID must be text like "@you:matrix.org".')
    matrixUserId = asMatrixId(input.matrixUserId ?? '')
    if (matrixUserId && !MATRIX_ID.test(matrixUserId)) throw new OwnerProfileError(`"${matrixUserId}" doesn’t look like a Matrix ID. It looks like @you:matrix.org.`)
  }

  const current = settings().owner ?? { name: '', timezone: '' }
  const nextName = name ?? current.name ?? ''
  const owner: Settings['owner'] = {
    name: nextName,
    // a name saved for the first time fixes the zone too (the server's, until they pick one)
    timezone: timezone || current.timezone || (nextName ? serverTimezone() : ''),
  }
  const mx = matrixUserId ?? current.matrixUserId
  if (mx !== undefined) owner.matrixUserId = mx
  if (input.showsWork !== undefined) owner.showsWork = input.showsWork
  updateSettings({ owner })
  if (about !== undefined) {
    fs.mkdirSync(paths.shared, { recursive: true })
    writeAtomic(userFile(), about ? about + '\n' : '')
  }
}
