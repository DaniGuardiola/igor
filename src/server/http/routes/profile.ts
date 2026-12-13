// The owner’s profile.
import type { Hono } from 'hono'
import { z } from 'zod'
import type { ChangedMeanwhile } from '@shared/api'
import { bus } from '../../bus'
import { OWNER_ABOUT_MAX, OWNER_NAME_MAX, OwnerProfileError, isValidTimezone, ownerAbout, ownerProfile, saveOwnerProfile } from '../../owner'
import { HttpError, json } from './common'

const profileSchema = z.object({
  name: z.string({ message: 'Please enter your name.' }).trim().min(1, 'Please enter your name.').max(OWNER_NAME_MAX, `The name can be up to ${OWNER_NAME_MAX} characters.`),
  timezone: z
    .string()
    .trim()
    .max(100)
    .refine((tz) => !tz || isValidTimezone(tz), { message: 'That timezone is not known (use an IANA name like "Europe/London").' })
    .optional(),
  about: z.string().max(OWNER_ABOUT_MAX, `"About you" can be up to ${OWNER_ABOUT_MAX} characters.`).optional(),
  aboutWas: z.string().optional(),
  matrixUserId: z.string().max(300).nullable().optional(),
  showsWork: z.boolean().optional(),
})

export function profileRoutes(api: Hono) {
  // not every device has a list of them
  api.get('/timezones', (c) => c.json(Intl.supportedValuesOf('timeZone')))
  api.get('/profile', (c) => c.json(ownerProfile()))
  api.put('/profile', async (c) => {
    const { aboutWas, ...input } = await json(c.req, profileSchema)
    const about = ownerAbout()
    if (input.about !== undefined && aboutWas !== undefined && aboutWas.trim() !== about) return c.json({ error: '“About you” was changed meanwhile.', content: about } satisfies ChangedMeanwhile, 409)
    let profile
    try {
      profile = saveOwnerProfile(input)
    } catch (e) {
      if (e instanceof OwnerProfileError) throw new HttpError(400, e.message)
      throw e
    }
    bus.publish({ type: 'profile.changed' })
    return c.json(profile)
  })
}
