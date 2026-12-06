/**
 * Validation failures raised by a NoteStore. Both backends (filesystem and
 * Qiniu) must throw this for client-caused errors — path problems, missing
 * sources/targets, invalid attachments — so the HTTP layer maps them to 400
 * instead of 500. Real I/O failures stay plain Errors and surface as 500.
 */
export class StoreValidationError extends Error {
  readonly statusCode = 400
  readonly code = 'invalid_request'

  constructor(message: string) {
    super(message)
    this.name = 'StoreValidationError'
  }
}

export function invalid(message: string): StoreValidationError {
  return new StoreValidationError(message)
}
