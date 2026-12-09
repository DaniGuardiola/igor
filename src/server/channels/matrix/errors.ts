/** A Matrix account problem the owner can act on, in plain words: 400 or 409 over HTTP. */
export class MatrixAccountError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 409 = 400,
  ) {
    super(message)
  }
}
