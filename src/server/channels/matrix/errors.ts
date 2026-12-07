import type { MatrixAccountNeeds } from '@shared/api'

/** A Matrix account problem the owner can act on (bad sign-in, account in use): 400 or 409 over HTTP. */
export class MatrixAccountError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 409 = 400,
    /** what would get it further */
    readonly needs?: MatrixAccountNeeds,
  ) {
    super(message)
  }
}
