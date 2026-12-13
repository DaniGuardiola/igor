// The owner’s profile.
import type { Hono } from 'hono'
import { z } from 'zod'
import { bus } from '../../bus'
import { OWNER_ABOUT_MAX, OWNER_NAME_MAX, OwnerProfileError, isValidTimezone, ownerProfile, saveOwnerProfile } from '../../owner'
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
  matrixUserId: z.string().max(300).nullable().optional(),
})

export function profileRoutes(api: Hono) {
  api.get('/profile', (c) => c.json(ownerProfile()))
  api.put('/profile', async (c) => {
    const input = await json(c.req, profileSchema)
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
