// Resend v6 never throws when a send fails. `resend.emails.send()` resolves to
// `{ data, error }` for an API rejection, a rate limit and a network failure
// alike, so a caller that only awaits it records every failure as sent and
// never retries it (independent review 2026-12-09, M20).
//
// Every `emails.send()` result in this app goes through `assertEmailSent`,
// which turns `error` (or a missing email id) into a thrown EmailSendError.
// The caller's own failure path then runs: nothing is marked sent, and the
// send stays retryable. lib/__tests__/send-results.test.mjs checks that every
// `emails.send(` call in app/ and lib/ is wrapped this way.
//
// No imports, on purpose: the tests load this file on its own.

/** The parts of a Resend `emails.send()` result this check reads. */
export interface EmailSendResultLike {
  data?: { id?: string | null } | null
  error?: {
    message?: string | null
    name?: string | null
    statusCode?: number | null
  } | null
}

export class EmailSendError extends Error {
  /** Resend's error name, e.g. `validation_error`, `rate_limit_exceeded`. */
  readonly code: string
  readonly statusCode: number | null

  constructor(code: string, statusCode: number | null, message: string) {
    super(message)
    this.name = 'EmailSendError'
    this.code = code
    this.statusCode = statusCode
  }
}

/**
 * Return the id Resend gave the email, or throw EmailSendError when Resend did
 * not accept it. The message carries Resend's error name, status and message,
 * never the recipient.
 */
export function assertEmailSent(result: EmailSendResultLike | null | undefined): string {
  const error = result?.error
  if (error) {
    const code = error.name || 'unknown_error'
    const statusCode = typeof error.statusCode === 'number' ? error.statusCode : null
    throw new EmailSendError(
      code,
      statusCode,
      `Email not sent (${code}${statusCode === null ? '' : `, ${statusCode}`}): ${error.message || 'no message'}`
    )
  }
  const id = result?.data?.id
  if (!id) {
    throw new EmailSendError('no_email_id', null, 'Email not sent: Resend returned no email id')
  }
  return id
}
